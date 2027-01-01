import test from 'node:test';
import assert from 'node:assert/strict';
import {compileLibraryDependencyObservation} from '../build/library-dependency-observation.js';

const sha = value => value.repeat(64).slice(0, 64);
const locator = {
  source_path: 'libraries/device.epru', source_sha256: sha('a'), document_id: 'dev-1',
  document_type: 'DEVICE', atom_id: 'meta-1', line: 17, field_path: '/attributes/Symbol',
};
const targetNamespace = {namespace_id: 'target-library-1', snapshot_id: 'target-snap', revision: 'target-rev', root_sha256: sha('c')};
const base = overrides => ({
  schema_version: 1,
  kind: 'jlceda-library-dependency-observation-input',
  source_snapshot: {namespace_id: 'source-project-1', snapshot_id: 'snap-1', root_sha256: sha('b'), revision: 'source-rev'},
  owner: {id: 'dev-1', kind: 'device'}, dependency_kind: 'SYMBOL', relation: 'DEVICE_META_SYMBOL',
  raw_reference: 'sym-1', source_locator: locator, target_namespace: targetNamespace,
  target_candidates: [],
  coverage: {
    inventory_id: 'inventory-1', target_namespace_id: targetNamespace.namespace_id,
    target_snapshot_id: targetNamespace.snapshot_id, target_revision: targetNamespace.revision, target_root_sha256: targetNamespace.root_sha256,
    enumeration_status: 'partial', complete: false, truncated: false, parser_status: 'success',
    supported_dependency_kinds: ['SYMBOL'],
  },
  verification: {state: 'verified', reviewer: 'caller'},
  ...overrides,
});
const candidate = (overrides = {}) => ({
  dependency_kind: 'SYMBOL', namespace_id: targetNamespace.namespace_id,
  snapshot_id: targetNamespace.snapshot_id, revision: targetNamespace.revision, root_sha256: targetNamespace.root_sha256,
  source_reference: 'sym-source-1', target_identity: {id: 'sym-1', kind: 'SYMBOL'},
  target_locator: {document_id: 'sym-1', document_type: 'SYMBOL'},
  evidence: [{evidence_id: 'evidence-1'}], ...overrides,
});
const completeCoverage = overrides => ({
  inventory_id: 'inventory-complete-1', target_namespace_id: targetNamespace.namespace_id,
  target_snapshot_id: targetNamespace.snapshot_id, target_revision: targetNamespace.revision, target_root_sha256: targetNamespace.root_sha256,
  enumeration_status: 'complete', complete: true, truncated: false, parser_status: 'success',
  supported_dependency_kinds: ['SYMBOL'], ...overrides,
});

const candidateFields = [
  'dependency_kind', 'namespace_id', 'snapshot_id', 'revision', 'root_sha256',
  'source_reference', 'target_identity', 'target_locator', 'evidence',
];
const candidateDataSites = row => [
  ...candidateFields.map(field => [field, row, field]),
  ...['id', 'kind'].map(field => [`target_identity.${field}`, row.target_identity, field]),
  ...['document_id', 'document_type'].map(field => [`target_locator.${field}`, row.target_locator, field]),
  ['evidence[0]', row.evidence, '0'],
  ['evidence[0].evidence_id', row.evidence[0], 'evidence_id'],
  ['evidence nested record', row.evidence[0].nested ??= {claim: 'unreviewed'}, 'claim'],
];

for (const enumerable of [true, false]) {
  for (const accessor of ['getter', 'throwing getter', 'setter']) {
    test(`candidate data gate rejects accessors: enumerable=${enumerable}, ${accessor}`, () => {
      for (let site = 0; site < candidateDataSites(candidate()).length; site++) {
        for (const matches of [true, false]) {
          const row = candidate();
          const [label, object, field] = candidateDataSites(row)[site];
          const value = object[field];
          let calls = 0;
          Object.defineProperty(object, field, {enumerable, configurable: true,
            ...(accessor === 'setter' ? {set() { calls++; }} : {get() {
              calls++;
              if (accessor === 'throwing getter') throw new Error('Candidate getter executed.');
              return value;
            }}),
          });
          const before = Object.getOwnPropertyDescriptors(object);
          assert.throws(() => compileLibraryDependencyObservation(base({
            coverage: completeCoverage(), target_candidates: [row],
            raw_reference: matches ? 'sym-1' : 'unmatched-reference',
          })), {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'}, label);
          assert.equal(calls, 0, label);
          assert.deepEqual(Object.getOwnPropertyDescriptors(object), before, label);
        }
      }
    });
  }
}

test('candidate data gate rejects hidden fields that JSON would omit', () => {
  for (let site = 0; site < candidateFields.length + 5; site++) {
    const row = candidate();
    const [label, object, field] = candidateDataSites(row)[site];
    Object.defineProperty(object, field, {enumerable: false});
    assert.throws(() => compileLibraryDependencyObservation(base({
      coverage: completeCoverage(), target_candidates: [row],
    })), /Dependency observation input must be JSON-serializable/, label);
  }
});

test('candidate data gate rejects container and candidate slot accessors without reads', () => {
  for (const container of [true, false]) {
    for (const enumerable of [true, false]) {
      for (const accessor of ['getter', 'throwing getter', 'setter']) {
        const input = base({coverage: completeCoverage(), target_candidates: [candidate()]});
        const object = container ? input : input.target_candidates;
        const field = container ? 'target_candidates' : '0';
        const value = object[field];
        let calls = 0;
        Object.defineProperty(object, field, {enumerable, configurable: true,
          ...(accessor === 'setter' ? {set() { calls++; }} : {get() {
            calls++;
            if (accessor === 'throwing getter') throw new Error('Candidate container getter executed.');
            return value;
          }}),
        });
        assert.throws(() => compileLibraryDependencyObservation(input),
          /Dependency observation input must be JSON-serializable/);
        assert.equal(calls, 0);
      }
    }
  }
});

test('candidate data gate rejects array hooks before they can execute', () => {
  for (const part of ['collection', 'evidence']) {
    for (const field of [Symbol.iterator, 'some', 'filter', 'flatMap']) {
      for (const getter of [true, false]) {
        const row = candidate();
        const input = base({coverage: completeCoverage(), target_candidates: [row]});
        const array = part === 'collection' ? input.target_candidates : row.evidence;
        let calls = 0;
        const hook = () => { calls++; throw new Error('Candidate array hook executed.'); };
        Object.defineProperty(array, field, getter ? {get: hook} : {value: hook});
        assert.throws(() => compileLibraryDependencyObservation(input),
          {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
        assert.equal(calls, 0);
      }
    }
  }
});

test('owner rejects an inherited id before reading it', () => {
  const input = base();
  const expected = compileLibraryDependencyObservation(input);
  const owner = {...input.owner};
  assert.deepEqual(compileLibraryDependencyObservation({
    ...input, owner: Object.assign(Object.create(null), owner),
  }), expected);

  delete owner.id;
  let calls = 0;
  Object.setPrototypeOf(owner, {
    get id() {
      calls++;
      throw new Error('Inherited owner getter executed.');
    },
  });
  assert.throws(() => compileLibraryDependencyObservation({...input, owner}),
    {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
  assert.equal(calls, 0);
});

test('source locator rejects an inherited field path before reading it', () => {
  const input = base();
  const expected = compileLibraryDependencyObservation(input);
  const sourceLocator = {...input.source_locator};
  assert.deepEqual(compileLibraryDependencyObservation({
    ...input, source_locator: Object.assign(Object.create(null), sourceLocator),
  }), expected);

  delete sourceLocator.field_path;
  let calls = 0;
  Object.setPrototypeOf(sourceLocator, {
    get field_path() {
      calls++;
      throw new Error('Inherited source locator getter executed.');
    },
  });
  assert.throws(() => compileLibraryDependencyObservation({...input, source_locator: sourceLocator}),
    {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
  assert.equal(calls, 0);
});

test('source snapshot rejects an inherited revision before reading it', () => {
  const input = base();
  const expected = compileLibraryDependencyObservation(input);
  const snapshot = {...input.source_snapshot};
  assert.deepEqual(compileLibraryDependencyObservation({
    ...input, source_snapshot: Object.assign(Object.create(null), snapshot),
  }), expected);

  delete snapshot.revision;
  let calls = 0;
  Object.setPrototypeOf(snapshot, {
    get revision() {
      calls++;
      throw new Error('Inherited source revision getter executed.');
    },
  });
  assert.throws(() => compileLibraryDependencyObservation({...input, source_snapshot: snapshot}),
    {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
  assert.equal(calls, 0);
});

test('target namespace rejects inherited revision before reading it', () => {
  const namespace = {...targetNamespace};
  const expected = compileLibraryDependencyObservation(base({coverage: completeCoverage()}));
  assert.equal(expected.coverage.absent_authorized, true);
  assert.deepEqual(compileLibraryDependencyObservation(base({
    target_namespace: Object.assign(Object.create(null), namespace), coverage: completeCoverage(),
  })), expected);
  delete namespace.revision;
  let calls = 0;
  Object.setPrototypeOf(namespace, {
    get revision() {
      calls++;
      throw new Error('Inherited target revision getter executed.');
    },
  });
  assert.throws(() => compileLibraryDependencyObservation(base({
    target_namespace: namespace, coverage: completeCoverage(),
  })), {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
  assert.equal(calls, 0);
});

test('coverage rejects inherited dependency kinds before reading them', () => {
  const coverage = completeCoverage();
  delete coverage.supported_dependency_kinds;
  let calls = 0;
  Object.setPrototypeOf(coverage, {
    get supported_dependency_kinds() {
      calls++;
      throw new Error('Inherited coverage getter executed.');
    },
  });
  assert.throws(() => compileLibraryDependencyObservation(base({coverage})),
    {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
  assert.equal(calls, 0);
});

test('coverage membership rejects non-enumerable dependency kind slots', () => {
  const kinds = ['SYMBOL'];
  const input = base({coverage: completeCoverage({supported_dependency_kinds: kinds})});
  assert.equal(compileLibraryDependencyObservation(input).coverage.absent_authorized, true);

  Object.defineProperty(kinds, '0', {enumerable: false});
  assert.throws(() => compileLibraryDependencyObservation(input),
    {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
});

test('coverage membership uses declared slots without invoking a caller includes method', () => {
  for (const kinds of [['SYMBOL'], ['FOOTPRINT']]) {
    const input = base({coverage: completeCoverage({supported_dependency_kinds: kinds})});
    const expected = compileLibraryDependencyObservation(input);
    let calls = 0;
    Object.defineProperty(kinds, 'includes', {value() {
      calls++;
      return kinds[0] !== 'SYMBOL';
    }});
    assert.deepEqual(compileLibraryDependencyObservation(input), expected);
    assert.equal(calls, 0);
  }
});

test('candidate data gate preserves JSON identity, conservative states and independent copies', () => {
  for (const reference_mode of ['target_id', 'source_id_mapping']) {
    for (const coverage of [completeCoverage(), base().coverage]) {
      const row = candidate({evidence: [{claim: {pages: [2, 1]}}]});
      const input = base({coverage, reference_mode, target_candidates: [row],
        raw_reference: reference_mode === 'target_id' ? 'sym-1' : 'sym-source-1'});
      const expected = compileLibraryDependencyObservation(JSON.parse(JSON.stringify(input)));
      for (const part of [row, row.target_identity, row.target_locator, row.evidence[0]]) {
        Object.setPrototypeOf(part, null);
      }
      const result = compileLibraryDependencyObservation(input);
      assert.deepEqual(result, expected);
      assert.equal(result.resolution.state, coverage.complete ? 'resolved' : 'unknown');
      assert.equal(result.verification.state, 'candidate-unreviewed');
      assert.equal(result.verification.equivalence, 'not-verified');
      assert.equal(result.verification.engineering_verified, false);
      // Candidates are evidence about resolution, not observation-ID material.
      assert.equal(compileLibraryDependencyObservation({...input, target_candidates: []}).observation_id,
        result.observation_id);
      row.target_identity.id = 'later-id';
      row.target_locator.document_id = 'later-document';
      row.evidence[0].claim.pages.push(9);
      assert.deepEqual(result, expected);
      result.resolution.candidates[0].evidence[0].claim.pages.push(8);
      assert.deepEqual(result.resolution.evidence, expected.resolution.evidence);
      if (result.resolution.target) {
        assert.deepEqual(result.resolution.target, expected.resolution.target);
        result.resolution.target.target_identity.id = 'returned-edit';
        assert.equal(row.target_identity.id, 'later-id');
        assert.equal(result.resolution.candidates[0].target_identity.id, 'sym-1');
      }
    }
  }
});

test('candidate data gate preserves opaque unknown evidence and ignores inherited evidence getters', () => {
  let calls = 0;
  const prototype = {get inherited() { calls++; throw new Error('Inherited evidence getter executed.'); }};
  const entry = Object.assign(Object.create(prototype), {claim: {state: 'unreviewed'}});
  Object.defineProperty(entry, 'hidden', {value: 'not-serialized'});
  const row = candidate({evidence: [entry, undefined, null, [, 'nested'], new Date(0), new Map([['claim', 1]])]});
  const result = compileLibraryDependencyObservation(base({target_candidates: [row]}));
  assert.equal(result.resolution.state, 'unknown');
  assert.equal(result.verification.engineering_verified, false);
  assert.deepEqual(result.resolution.evidence, structuredClone(row.evidence));
  assert.equal(calls, 0);
});

test('candidate data gate rejects inherited fields and custom record prototypes without reads', () => {
  for (const part of ['candidate', 'target_identity', 'target_locator']) {
    for (const getter of [false, true]) {
      const row = candidate();
      const object = part === 'candidate' ? row : row[part];
      const field = part === 'candidate' ? 'namespace_id' : part === 'target_identity' ? 'id' : 'document_id';
      const value = object[field];
      let calls = 0;
      const prototype = {};
      Object.defineProperty(prototype, field, getter
        ? {get() { calls++; throw new Error('Inherited candidate getter executed.'); }} : {value});
      Object.setPrototypeOf(object, prototype);
      delete object[field];
      assert.throws(() => compileLibraryDependencyObservation(base({
        coverage: completeCoverage(), target_candidates: [row],
      })), /Dependency observation input must be JSON-serializable/, part);
      assert.equal(calls, 0, part);
    }
  }
});

test('candidate data gate rejects proxies without invoking traps', () => {
  for (const part of ['collection', 'candidate', 'target_identity', 'target_locator', 'evidence', 'entry']) {
    for (const revoked of [false, true]) {
      const row = candidate();
      const input = base({coverage: completeCoverage(), target_candidates: [row]});
      const object = part === 'collection' ? input.target_candidates : part === 'candidate' ? row
        : part === 'entry' ? row.evidence[0] : row[part];
      let calls = 0;
      const {proxy, revoke} = Proxy.revocable(object, Object.fromEntries(
        ['get', 'getPrototypeOf', 'ownKeys', 'getOwnPropertyDescriptor', 'has'].map(trap => [trap, () => {
          calls++;
          throw new Error('Candidate proxy trap executed.');
        }])));
      if (part === 'collection') input.target_candidates = proxy;
      else if (part === 'candidate') input.target_candidates[0] = proxy;
      else if (part === 'entry') row.evidence[0] = proxy;
      else row[part] = proxy;
      if (revoked) revoke();
      assert.throws(() => compileLibraryDependencyObservation(input),
        {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'}, part);
      assert.equal(calls, 0, part);
    }
  }
});

for (const [label, makeValue] of [
  ['Date', () => new Date('2027-01-01T00:00:00Z')],
  ['Map', () => new Map([['reference', 'sym-1']])],
  ['Set', () => new Set(['sym-1'])], ['RegExp', () => /sym-1/],
  ['boxed string', () => new String('sym-1')],
  ['boxed number', () => new Number(1)], ['boxed boolean', () => new Boolean(false)],
  ['class instance', () => new (class Reference {id = 'sym-1';})()],
]) {
  test(`rejects non-record identity objects: ${label}`, () => {
    for (const overrides of [
      value => ({raw_reference: value}),
      value => ({raw_reference: {reference: value}}),
      value => ({raw_reference: ['reference', value]}),
      value => ({source_locator: {...locator, coordinates: {reference: value}}}),
    ]) {
      for (const reference_mode of ['target_id', 'source_id_mapping']) {
        for (const coverage of [completeCoverage(), base().coverage]) {
          const value = makeValue();
          const prototype = Object.getPrototypeOf(value);
          const input = base({...overrides(value), reference_mode, coverage});
          const before = structuredClone(input);
          assert.throws(() => compileLibraryDependencyObservation(input),
            /Dependency observation input must be JSON-serializable/);
          assert.deepEqual(structuredClone(input), before);
          assert.equal(Object.getPrototypeOf(value), prototype);
        }
      }
    }
  });
}

test('plain identity records preserve parent IDs and conservative states', () => {
  // Captured from parent f3d4d0a9285ea44794869853c3a731656d7abd0b before the prototype guard.
  for (const [raw_reference, targetId, mappedId] of [
    [{}, 'depobs-75b9bc5a53d8587f2070863042c453e3c7862d98ff894946a594b02089920da9',
      'depobs-9e9934bd6909fba6c053a2da2f60e764a59fcf84dc324203b10a7a8b2b2d8e1c'],
    [{reference: {id: 'sym-1'}},
      'depobs-bc1a045c0a7715ba707c1174c3430304ae894c1e963d5f177cb513a490ae4519',
      'depobs-b266a0e2bbf4a95bb0178e2329cad413e0dd1dc7471b5d660dcfa800064dcb28'],
    [Object.assign(Object.create(null), {reference: Object.assign(Object.create(null), {id: 'sym-1'})}),
      'depobs-bc1a045c0a7715ba707c1174c3430304ae894c1e963d5f177cb513a490ae4519',
      'depobs-b266a0e2bbf4a95bb0178e2329cad413e0dd1dc7471b5d660dcfa800064dcb28'],
  ]) {
    for (const [reference_mode, expectedId] of [['target_id', targetId], ['source_id_mapping', mappedId]]) {
      const input = base({raw_reference, reference_mode});
      const before = JSON.stringify(input);
      const prototype = Object.getPrototypeOf(raw_reference);
      const result = compileLibraryDependencyObservation(input);
      assert.equal(result.observation_id, expectedId);
      assert.deepEqual(result.raw_reference, JSON.parse(JSON.stringify(raw_reference)));
      assert.equal(result.observation_state, 'invalid-reference');
      assert.equal(result.resolution.state, 'unknown');
      assert.equal(result.resolution.target, null);
      assert.equal(result.coverage.absent_authorized, false);
      assert.equal(result.verification.state, 'candidate-unreviewed');
      assert.equal(result.verification.equivalence, 'not-verified');
      assert.equal(result.verification.engineering_verified, false);
      assert.deepEqual(compileLibraryDependencyObservation(input), result);
      assert.equal(JSON.stringify(input), before);
      assert.equal(Object.getPrototypeOf(raw_reference), prototype);
    }
  }
});

test('rejects a self-referencing identity record with the JSON contract error', () => {
  const raw_reference = {};
  raw_reference.self = raw_reference;
  assert.throws(() => compileLibraryDependencyObservation(base({raw_reference})),
    {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
  assert.equal(raw_reference.self, raw_reference);
});

test('rejects an indirect identity cycle through an array with the JSON contract error', () => {
  const coordinates = [];
  const source_locator = {...locator, coordinates};
  coordinates.push(source_locator);
  assert.throws(() => compileLibraryDependencyObservation(base({source_locator})),
    {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
  assert.equal(coordinates[0], source_locator);
});

test('accepts shared acyclic identity values with the same ID as duplicated JSON values', () => {
  const shared = [{id: 'sym-1'}];
  const raw_reference = {first: shared, second: shared};
  const result = compileLibraryDependencyObservation(base({raw_reference}));
  const duplicated = compileLibraryDependencyObservation(base({raw_reference: JSON.parse(JSON.stringify(raw_reference))}));
  assert.equal(result.observation_id, duplicated.observation_id);
  assert.equal(raw_reference.first, raw_reference.second);
});

test('non-record candidate evidence remains outside the identity object gate', () => {
  const evidence = [new Date('2027-01-01T00:00:00Z'), new Map([['claim', 'unreviewed']])];
  for (const coverage of [completeCoverage(), base().coverage]) {
    const input = base({coverage, target_candidates: [candidate({evidence})]});
    const before = structuredClone(input);
    const result = compileLibraryDependencyObservation(input);
    assert.deepEqual(result.resolution.evidence, evidence);
    assert.equal(result.resolution.state, coverage.complete ? 'resolved' : 'unknown');
    assert.equal(result.resolution.target === null, !coverage.complete);
    assert.equal(result.verification.engineering_verified, false);
    assert.deepEqual(input, before);
  }
});

test('rejects identity accessors without invoking getters', () => {
  for (const [label, install] of [
    ['source_snapshot', (input, calls) => Object.defineProperty(input, 'source_snapshot', {
      enumerable: true, configurable: true, get() { calls.value++; return base().source_snapshot; },
    })],
    ['owner', (input, calls) => Object.defineProperty(input, 'owner', {
      enumerable: true, configurable: true, get() { calls.value++; return base().owner; },
    })],
    ['raw_reference', (input, calls) => Object.defineProperty(input, 'raw_reference', {
      enumerable: true, configurable: true, get() { calls.value++; return 'sym-1'; },
    })],
    ['source_locator', (input, calls) => Object.defineProperty(input, 'source_locator', {
      enumerable: true, configurable: true, get() { calls.value++; return locator; },
    })],
    ['target_namespace', (input, calls) => Object.defineProperty(input, 'target_namespace', {
      enumerable: true, configurable: true, get() { calls.value++; return targetNamespace; },
    })],
  ]) {
    const calls = {value: 0};
    const input = base();
    install(input, calls);
    assert.throws(() => compileLibraryDependencyObservation(input),
      /Dependency observation input must be JSON-serializable/, label);
    assert.equal(calls.value, 0, label);
  }

  for (const [label, makeValue] of [
    ['source_snapshot nested', () => base().source_snapshot],
    ['owner nested', () => base().owner],
    ['raw_reference nested', () => ({reference: 'sym-1'})],
    ['source_locator coordinates nested', () => ({...locator, coordinates: {x: 1}})],
    ['target_namespace nested', () => ({...targetNamespace, lineage: {revision: 'target-rev'}})],
  ]) {
    let calls = 0;
    const value = makeValue();
    const target = label === 'source_locator coordinates nested' ? value.coordinates : value;
    Object.defineProperty(target, 'accessor', {
      enumerable: true,
      configurable: true,
      get() { calls++; return 'must-not-be-read'; },
    });
    const input = label === 'source_snapshot nested' ? base({source_snapshot: value})
      : label === 'owner nested' ? base({owner: value})
        : label === 'raw_reference nested' ? base({raw_reference: value})
          : label === 'source_locator coordinates nested' ? base({source_locator: value})
            : base({target_namespace: value});
    assert.throws(() => compileLibraryDependencyObservation(input),
      /Dependency observation input must be JSON-serializable/, label);
    assert.equal(calls, 0, label);
  }

  let calls = 0;
  const rawReference = ['sym-1'];
  Object.defineProperty(rawReference, 0, {
    enumerable: true,
    configurable: true,
    get() { calls++; return 'must-not-be-read'; },
  });
  assert.throws(() => compileLibraryDependencyObservation(base({raw_reference: rawReference})),
    /Dependency observation input must be JSON-serializable/, 'dense array index');
  assert.equal(calls, 0);
});

test('rejects inherited identity properties without invoking getters', () => {
  for (const [label, value] of [
    ['source_snapshot', base().source_snapshot],
    ['owner', base().owner],
    ['raw_reference', 'sym-1'],
    ['source_locator', locator],
    ['target_namespace', targetNamespace],
  ]) {
    const calls = {value: 0};
    const prototype = {};
    Object.defineProperty(prototype, label, {
      enumerable: true,
      configurable: true,
      get() { calls.value++; return value; },
    });
    const input = base();
    delete input[label];
    Object.setPrototypeOf(input, prototype);
    assert.throws(() => compileLibraryDependencyObservation(input),
      /Dependency observation input must be JSON-serializable/, label);
    assert.equal(calls.value, 0, label);
  }

  for (const [label, value] of [
    ['source_snapshot', base().source_snapshot],
    ['owner', base().owner],
    ['raw_reference', 'sym-1'],
    ['source_locator', locator],
    ['target_namespace', targetNamespace],
  ]) {
    const input = base();
    delete input[label];
    Object.setPrototypeOf(input, {[label]: value});
    assert.throws(() => compileLibraryDependencyObservation(input),
      /Dependency observation input must be JSON-serializable/, `${label} data`);
  }
});

const scalarIdentityFields = [
  ['dependency_kind', 'SYMBOL'],
  ['relation', 'DEVICE_META_SYMBOL'],
  ['reference_mode', 'target_id'],
];

test('rejects scalar identity accessors without invoking getters', () => {
  for (const [field, value] of scalarIdentityFields) {
    for (const inherited of [false, true]) {
      let calls = 0;
      const input = base();
      delete input[field];
      const owner = inherited ? {} : input;
      Object.defineProperty(owner, field, {
        enumerable: true,
        get() { calls++; return value; },
      });
      if (inherited) Object.setPrototypeOf(input, owner);

      const label = `${field}, inherited=${inherited}`;
      assert.throws(() => compileLibraryDependencyObservation(input),
        /Dependency observation input must be JSON-serializable/, label);
      assert.equal(calls, 0, label);
    }
  }
});

test('rejects inherited scalar identity data properties', () => {
  for (const [field, value] of scalarIdentityFields) {
    const input = base();
    delete input[field];
    Object.setPrototypeOf(input, {[field]: value});

    assert.throws(() => compileLibraryDependencyObservation(input),
      /Dependency observation input must be JSON-serializable/, field);
  }
});

for (const [shape, makeArray] of [
  ['all-hole', () => Array(1)], ['leading', () => [, 'sym-1']],
  ['middle', () => ['first', , 'last']], ['trailing', () => ['sym-1', ,]],
]) {
  test(`rejects sparse identity arrays: ${shape}`, () => {
    for (const overrides of [
      value => ({raw_reference: value}),
      value => ({raw_reference: {reference: value}}),
      value => ({raw_reference: ['reference', value]}),
      value => ({source_locator: {...locator, coordinates: {samples: value}}}),
    ]) {
      for (const reference_mode of ['target_id', 'source_id_mapping']) {
        for (const coverage of [completeCoverage(), base().coverage]) {
          const input = base({...overrides(makeArray()), reference_mode, coverage});
          const before = structuredClone(input);
          assert.throws(() => compileLibraryDependencyObservation(input),
            /Dependency observation input must be JSON-serializable/);
          assert.deepEqual(input, before);
        }
      }
    }
  });
}

for (const key of ['map', 'constructor']) {
  test(`canonical identity arrays ignore the ${key} property`, () => {
    const values = ['sym-1', {id: 'sym-2'}, null];
    const raw_reference = [...values];
    let reads = 0;
    Object.defineProperty(raw_reference, key, {
      get() {
        reads++;
        return Array.prototype[key];
      },
    });

    for (const reference_mode of ['target_id', 'source_id_mapping']) {
      const expected = compileLibraryDependencyObservation(base({raw_reference: values, reference_mode}));
      const actual = compileLibraryDependencyObservation(base({raw_reference, reference_mode}));
      assert.deepEqual(actual, expected);
    }
    assert.equal(reads, 0);
  });
}

test('raw reference identity rejects arrays with custom prototypes', () => {
  const reference = ['sym-1'];
  const input = base({raw_reference: {reference}});
  assert.deepEqual(compileLibraryDependencyObservation(input).raw_reference, input.raw_reference);

  Object.setPrototypeOf(reference, Object.create(Array.prototype));
  assert.throws(() => compileLibraryDependencyObservation(input),
    {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
});

test('raw reference identity rejects enumerable array metadata', () => {
  const reference = ['sym-1'];
  const input = base({raw_reference: {reference}});
  assert.deepEqual(compileLibraryDependencyObservation(input).raw_reference, input.raw_reference);
  reference.label = 'extra metadata';
  assert.throws(() => compileLibraryDependencyObservation(input),
    {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
});

test('raw reference identity rejects a non-enumerable array slot', () => {
  const raw_reference = {reference: ['sym-1']};
  const input = base({raw_reference});
  assert.deepEqual(compileLibraryDependencyObservation(input).raw_reference, raw_reference);
  Object.defineProperty(raw_reference.reference, '0', {enumerable: false});
  assert.throws(() => compileLibraryDependencyObservation(input),
    {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
});

test('dense identity arrays preserve parent IDs and conservative states', () => {
  // Captured from parent e53962838a801920cfff968117be329d4d6a8d80 before the slot guard.
  for (const [raw_reference, targetId, mappedId] of [
    [[], 'depobs-db175cd49662a52276666590562a4576614ff29eb2e27faafe1e572f44620f7d',
      'depobs-4c904b46b656eebec81ca0faa4d90ad212159d4bf311aa09ba0fc811025109fe'],
    [[null], 'depobs-0fd7a946842f09e7e5cebed90082dee60d55e906085e40bd76d9af1970662d5e',
      'depobs-2f20d3631478dfb496db7c03febb30a5127d90e7007ae03a8f2728ab2be4d118'],
    [{reference: [null, [], ['sym-1']]},
      'depobs-c4eef03004d18b0ede40ced4d98a9eee74e8d7090d13b42a74442b2e8006429e',
      'depobs-7175f2785e8f15214a7b6976882f294951afc9bb45a052bf5f1ee21cb6e65402'],
  ]) {
    for (const [reference_mode, expectedId] of [['target_id', targetId], ['source_id_mapping', mappedId]]) {
      const input = base({raw_reference, reference_mode});
      const before = structuredClone(input);
      const result = compileLibraryDependencyObservation(input);
      assert.equal(result.observation_id, expectedId);
      assert.deepEqual(result.raw_reference, raw_reference);
      assert.deepEqual(JSON.parse(JSON.stringify(result)).raw_reference, raw_reference);
      assert.equal(result.observation_state, 'invalid-reference');
      assert.equal(result.resolution.state, 'unknown');
      assert.equal(result.resolution.target, null);
      assert.equal(result.coverage.absent_authorized, false);
      assert.equal(result.verification.state, 'candidate-unreviewed');
      assert.equal(result.verification.equivalence, 'not-verified');
      assert.equal(result.verification.engineering_verified, false);
      assert.deepEqual(compileLibraryDependencyObservation(input), result);
      assert.deepEqual(input, before);
    }
  }
});

for (const [label, value] of [['NaN', NaN], ['Infinity', Infinity], ['-Infinity', -Infinity]]) {
  for (const [shape, raw_reference] of [
    ['direct', value], ['object', {reference: {value}}], ['array', ['reference', [value]]],
  ]) {
    test(`rejects non-finite identity numbers: ${label}, ${shape}`, () => {
      for (const reference_mode of ['target_id', 'source_id_mapping']) {
        for (const coverage of [completeCoverage(), base().coverage]) {
          const input = base({raw_reference, reference_mode, coverage});
          const before = structuredClone(input);
          assert.throws(() => compileLibraryDependencyObservation(input),
            /Dependency observation input must be JSON-serializable/);
          assert.deepEqual(input, before);
        }
      }
    });
  }
}

test('finite identity numbers and explicit null preserve conservative observations', () => {
  for (const raw_reference of [null, 0, -1, 0.5, Number.MAX_VALUE, {reference: {value: 12}}, ['reference', [12]]]) {
    for (const reference_mode of ['target_id', 'source_id_mapping']) {
      const input = base({
        raw_reference, reference_mode, coverage: completeCoverage(),
        source_locator: {...locator, coordinates: {x: 0.5, y: -1}},
      });
      const before = structuredClone(input);
      const result = compileLibraryDependencyObservation(input);
      assert.equal(result.observation_state, 'invalid-reference');
      assert.deepEqual(result.raw_reference, raw_reference);
      assert.deepEqual(JSON.parse(JSON.stringify(result)).raw_reference, raw_reference);
      assert.deepEqual(result.source_locator, input.source_locator);
      assert.equal(result.resolution.state, 'unknown');
      assert.equal(result.resolution.target, null);
      assert.equal(result.coverage.absent_authorized, false);
      assert.equal(result.verification.state, 'candidate-unreviewed');
      assert.equal(result.verification.equivalence, 'not-verified');
      assert.equal(result.verification.engineering_verified, false);
      assert.deepEqual(compileLibraryDependencyObservation(input), result);
      assert.deepEqual(input, before);
    }
  }
});

test('reference presence distinguishes omitted input from an explicit missing marker', () => {
  for (const reference_mode of ['target_id', 'source_id_mapping']) {
    for (const coverage of [completeCoverage(), base().coverage]) {
      const omitted = base({reference_mode, coverage});
      delete omitted.raw_reference;
      const explicit = base({reference_mode, coverage, raw_reference: {missing: true}});
      const before = structuredClone([omitted, explicit]);
      const missing = compileLibraryDependencyObservation(omitted);
      const malformed = compileLibraryDependencyObservation(explicit);
      assert.equal(missing.observation_state, 'missing-reference');
      assert.equal(malformed.observation_state, 'invalid-reference');
      assert.equal(missing.raw_reference, null);
      assert.deepEqual(malformed.raw_reference, {missing: true});
      assert.notEqual(missing.observation_id, malformed.observation_id);
      for (const [input, result] of [[omitted, missing], [explicit, malformed]]) {
        assert.deepEqual(compileLibraryDependencyObservation(input), result);
        assert.equal(result.resolution.state, 'unknown');
        assert.equal(result.resolution.target, null);
        assert.equal(result.coverage.absent_authorized, false);
        assert.equal(result.verification.state, 'candidate-unreviewed');
        assert.equal(result.verification.equivalence, 'not-verified');
        assert.equal(result.verification.engineering_verified, false);
      }
      assert.deepEqual([omitted, explicit], before);
    }
  }
});

test('reference presence correction preserves existing explicit reference IDs', () => {
  // Captured from parent 40d8f82d2c07629533a3f32d5317489821916061 before the fix.
  for (const [raw_reference, expected] of [
    ['sym-1', 'depobs-2f02ff254830a92333cb93b88a631e2d6a3d1a8f663c99cf40704c8c31871c2b'],
    [null, 'depobs-efdaa5f764ca26abd4c6062821879d750b50303846fe010615c33d3dadf98f90'],
    [{missing: true}, 'depobs-a87b2230cf1d5e5632e2f4d88c72fad245439bdf29da773ac6fede4129e73cd1'],
  ]) {
    assert.equal(compileLibraryDependencyObservation(base({raw_reference})).observation_id, expected);
  }
});

test('resolves one exact target candidate and preserves source/target locators', () => {
  const result = compileLibraryDependencyObservation(base({coverage: completeCoverage(), target_candidates: [candidate()]}));
  assert.equal(result.observation_state, 'observed');
  assert.equal(result.resolution.state, 'resolved');
  assert.equal(result.resolution.target.target_identity.id, 'sym-1');
  assert.equal(result.source_locator.field_path, '/attributes/Symbol');
  assert.equal(result.resolution.evidence[0].evidence_id, 'evidence-1');
  assert.equal(result.verification.state, 'candidate-unreviewed');
  assert.equal(result.verification.engineering_verified, false);
  assert.equal(result.verification.caller_claim.state, 'verified');
});

test('verification caller claim requires an own data property and remains detached', () => {
  const input = base({verification: {state: 'verified', nested: {claim: 'caller'}}});
  const result = compileLibraryDependencyObservation(input);
  assert.deepEqual(result.verification.caller_claim, input.verification);
  assert.notEqual(result.verification.caller_claim, input.verification);
  input.verification.nested.claim = 'changed-input';
  assert.equal(result.verification.caller_claim.nested.claim, 'caller');
  result.verification.caller_claim.nested.claim = 'changed-output';
  assert.equal(input.verification.nested.claim, 'changed-input');
  assert.equal(result.verification.state, 'candidate-unreviewed');
  assert.equal(result.verification.equivalence, 'not-verified');
  assert.equal(result.verification.engineering_verified, false);
});

for (const kind of ['getter', 'setter', 'inherited getter', 'inherited data']) {
  test(`verification caller claim rejects ${kind} without reading`, () => {
    const input = base();
    let calls = 0;
    if (kind === 'getter' || kind === 'setter') {
      Object.defineProperty(input, 'verification', kind === 'getter'
        ? {enumerable: true, configurable: true, get() { calls++; throw new Error('verification getter executed'); }}
        : {enumerable: true, configurable: true, set() { calls++; }});
    } else {
      const prototype = {};
      Object.defineProperty(prototype, 'verification', kind === 'inherited getter'
        ? {get() { calls++; throw new Error('inherited verification getter executed'); }}
        : {value: {state: 'inherited'}});
      Object.setPrototypeOf(input, prototype);
      delete input.verification;
    }
    assert.throws(() => compileLibraryDependencyObservation(input),
      {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
    assert.equal(calls, 0);
  });
}

test('rejects a root input proxy before reflection or property access', () => {
  const calls = [];
  const input = new Proxy(base(), {
    getOwnPropertyDescriptor(target, key) {
      calls.push(['descriptor', key]);
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
    get(target, key, receiver) {
      calls.push(['get', key]);
      return Reflect.get(target, key, receiver);
    },
  });
  assert.throws(() => compileLibraryDependencyObservation(input),
    {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
  assert.deepEqual(calls, []);

  const {proxy, revoke} = Proxy.revocable(base(), {});
  revoke();
  assert.throws(() => compileLibraryDependencyObservation(proxy),
    {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
});

test('rejects proxies during identity data traversal before reflecting on them', () => {
  const calls = [];
  const namespace = base().source_snapshot;
  const source_snapshot = new Proxy(namespace, {
    getPrototypeOf(target) {
      calls.push('getPrototypeOf');
      return Reflect.getPrototypeOf(target);
    },
  });
  assert.throws(() => compileLibraryDependencyObservation(base({source_snapshot})),
    {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
  assert.deepEqual(calls, []);

  const {proxy, revoke} = Proxy.revocable([], {});
  revoke();
  assert.throws(() => compileLibraryDependencyObservation(base({raw_reference: {nested: proxy}})),
    {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
});

test('rejects a Proxy encountered while checking an omitted input field for inheritance', () => {
  const input = base();
  delete input.verification;
  const calls = [];
  const prototype = new Proxy({}, {
    getOwnPropertyDescriptor(target, key) {
      calls.push(key);
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
  });
  Object.setPrototypeOf(input, Object.create(prototype));
  const error = {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'};
  assert.throws(() => compileLibraryDependencyObservation(input), error);
  assert.deepEqual(calls, []);

  const {proxy, revoke} = Proxy.revocable({}, {});
  Object.setPrototypeOf(input, proxy);
  revoke();
  assert.throws(() => compileLibraryDependencyObservation(input), error);
});

test('verification caller claim rejects direct and revoked proxies', () => {
  for (const revoked of [false, true]) {
    const input = base();
    const {proxy, revoke} = Proxy.revocable({state: 'verified'}, {});
    input.verification = proxy;
    if (revoked) revoke();
    assert.throws(() => compileLibraryDependencyObservation(input), /DataCloneError|Dependency observation input must be JSON-serializable/);
  }
});

for (const [shape, evidence] of [
  ['null', null], ['object', {evidence_id: 'evidence-1'}],
  ['array-like object', {0: {evidence_id: 'evidence-1'}, length: 1}],
  ['string', 'evidence-1'], ['number', 1], ['boolean', false],
]) {
  test(`rejects non-array candidate evidence: ${shape}`, () => {
    for (const reference_mode of ['target_id', 'source_id_mapping']) {
      for (const coverage of [completeCoverage(), base().coverage]) {
        for (const matches of [true, false]) {
          const row = candidate({evidence});
          const input = base({
            reference_mode, coverage, target_candidates: [row],
            raw_reference: matches
              ? (reference_mode === 'target_id' ? row.target_identity.id : row.source_reference)
              : 'unmatched-reference',
          });
          const before = structuredClone(input);
          assert.throws(() => compileLibraryDependencyObservation(input),
            /Target candidate evidence must be an array when supplied/,
            `${reference_mode}, ${coverage.enumeration_status}, matches=${matches}`);
          assert.deepEqual(input, before);
        }
      }
    }
  });
}

for (const [shape, makeEvidence] of [
  ['all holes', () => new Array(2)],
  ['leading hole', () => [, {evidence_id: 'last'}]],
  ['interior hole', () => [{evidence_id: 'first'}, , {evidence_id: 'last'}]],
  ['trailing hole', () => {const evidence = [{evidence_id: 'first'}]; evidence.length = 2; return evidence;}],
]) {
  test(`rejects sparse candidate evidence slots: ${shape}`, () => {
    for (const reference_mode of ['target_id', 'source_id_mapping']) {
      for (const coverage of [completeCoverage(), base().coverage]) {
        for (const matches of [true, false]) {
          const row = candidate({evidence: makeEvidence()});
          const input = base({
            reference_mode, coverage, target_candidates: [row],
            raw_reference: matches
              ? (reference_mode === 'target_id' ? row.target_identity.id : row.source_reference)
              : 'unmatched-reference',
          });
          const before = structuredClone(input);
          assert.throws(() => compileLibraryDependencyObservation(input),
            /Target candidate evidence arrays must not contain missing slots/,
            `${reference_mode}, ${coverage.enumeration_status}, matches=${matches}`);
          assert.deepEqual(input, before);
        }
      }
    }
  });
}

test('dense candidate evidence slots preserve explicit unknown entries and nested arrays', () => {
  const evidence = [undefined, null, false, 0, 'claim', {evidence_id: 'last'}, [, 'nested']];
  for (const reference_mode of ['target_id', 'source_id_mapping']) {
    for (const coverage of [completeCoverage(), base().coverage]) {
      for (const matches of [true, false]) {
        const row = candidate({evidence});
        const input = base({
          reference_mode, coverage, target_candidates: [row],
          raw_reference: matches
            ? (reference_mode === 'target_id' ? row.target_identity.id : row.source_reference)
            : 'unmatched-reference',
        });
        const before = structuredClone(input);
        const result = compileLibraryDependencyObservation(input);
        const expectedState = matches ? (coverage.complete ? 'resolved' : 'unknown')
          : (coverage.complete && reference_mode === 'target_id' ? 'absent' : 'unknown');
        assert.equal(result.resolution.state, expectedState);
        assert.deepEqual(result.resolution.candidates, matches ? [row] : []);
        assert.deepEqual(result.resolution.evidence, matches ? evidence : []);
        assert.equal(result.coverage.absent_authorized, expectedState === 'absent');
        assert.equal(result.verification.state, 'candidate-unreviewed');
        assert.equal(result.verification.equivalence, 'not-verified');
        assert.equal(result.verification.engineering_verified, false);
        assert.deepEqual(input, before);
      }
    }
  }
});

test('omitted, undefined and empty candidate evidence preserve lookup and verification states', () => {
  for (const evidence of ['omitted', undefined, []]) {
    for (const reference_mode of ['target_id', 'source_id_mapping']) {
      for (const coverage of [completeCoverage(), base().coverage]) {
        const row = candidate({evidence});
        if (evidence === 'omitted') delete row.evidence;
        const input = base({
          reference_mode, coverage, target_candidates: [row],
          raw_reference: reference_mode === 'target_id' ? row.target_identity.id : row.source_reference,
        });
        const before = structuredClone(input);
        const result = compileLibraryDependencyObservation(input);
        assert.equal(result.resolution.state, coverage.complete ? 'resolved' : 'unknown');
        assert.deepEqual(result.resolution.target, coverage.complete ? row : null);
        assert.deepEqual(result.resolution.candidates, [row]);
        assert.deepEqual(result.resolution.evidence, []);
        assert.equal(result.coverage.absent_authorized, false);
        assert.equal(result.verification.state, 'candidate-unreviewed');
        assert.equal(result.verification.equivalence, 'not-verified');
        assert.equal(result.verification.engineering_verified, false);
        assert.deepEqual(input, before);
      }
    }
  }
});

test('candidate evidence arrays retain unknown entries, nesting and candidate order', () => {
  const first = candidate({evidence: [null, 'raw-claim', 7, false, [{pages: [2, 1]}]]});
  const second = candidate({evidence: [{evidence_id: 'second'}, ['nested', null]]});
  for (const rows of [[first], [first, second]]) {
    for (const reference_mode of ['target_id', 'source_id_mapping']) {
      const input = base({
        reference_mode, coverage: completeCoverage(), target_candidates: rows,
        raw_reference: reference_mode === 'target_id' ? first.target_identity.id : first.source_reference,
      });
      const before = structuredClone(input);
      const result = compileLibraryDependencyObservation(input);
      assert.equal(result.resolution.state, rows.length === 1 ? 'resolved' : 'ambiguous');
      assert.deepEqual(result.resolution.target, rows.length === 1 ? first : null);
      assert.deepEqual(result.resolution.candidates, rows);
      assert.deepEqual(result.resolution.evidence,
        rows.length === 1 ? first.evidence : [...first.evidence, ...second.evidence]);
      assert.equal(result.verification.engineering_verified, false);
      assert.deepEqual(input, before);
    }
  }
});

test('detaches compiled evidence from later caller edits', () => {
  const row = candidate({evidence: [
    {evidence_id: 'evidence-1', locator: {line: 17}, pages: [1, 2]},
    {evidence_id: 'evidence-2'},
  ]});
  const expected = structuredClone(row.evidence);
  const result = compileLibraryDependencyObservation(base({
    coverage: completeCoverage(), target_candidates: [row],
  }));
  assert.equal(result.resolution.state, 'resolved');
  row.evidence[0].locator.line = 99;
  row.evidence[0].pages.push(3);
  row.evidence.push({evidence_id: 'later'});
  assert.deepEqual(result.resolution.evidence, expected);
  assert.deepEqual(result.resolution.target.evidence, expected);
  assert.deepEqual(result.resolution.candidates[0].evidence, expected);
});

test('detaches returned evidence edits from caller and sibling evidence', () => {
  const row = candidate({evidence: [
    {evidence_id: 'evidence-1', locator: {line: 17}, pages: [1, 2]},
    {evidence_id: 'evidence-2'},
  ]});
  const input = base({coverage: completeCoverage(), target_candidates: [row]});
  const original = structuredClone(input);
  const result = compileLibraryDependencyObservation(input);
  assert.equal(result.resolution.state, 'resolved');
  result.resolution.evidence[0].locator.line = 99;
  result.resolution.evidence[0].pages.push(3);
  result.resolution.evidence.push({evidence_id: 'later'});
  assert.deepEqual(input, original);
  assert.deepEqual(result.resolution.target.evidence, original.target_candidates[0].evidence);
  assert.deepEqual(result.resolution.candidates[0].evidence, original.target_candidates[0].evidence);
});

test('does not resolve an exact candidate from failed, unknown or truncated inventory', () => {
  const row = candidate();
  for (const [field, value] of [
    ['parser_status', 'failed'],
    ['parser_status', 'partial'],
    ['parser_status', 'unknown'],
    ['parser_status', undefined],
    ['enumeration_status', 'failed'],
    ['enumeration_status', 'unknown'],
    ['enumeration_status', undefined],
    ['truncated', true],
    ['truncated', undefined],
  ]) {
    const coverage = {...base().coverage, [field]: value};
    if (value === undefined) delete coverage[field];
    const result = compileLibraryDependencyObservation(base({coverage, target_candidates: [row]}));
    assert.equal(result.resolution.state, 'unknown', `${field}: ${value}`);
    assert.equal(result.resolution.target, null);
    assert.deepEqual(result.resolution.candidates, [row]);
    assert.deepEqual(result.resolution.evidence, row.evidence);
    assert.equal(result.coverage.absent_authorized, false);
  }
});

for (const reference_mode of ['target_id', 'source_id_mapping']) {
  test(`inventory completeness gates independently block success: ${reference_mode}`, () => {
    const row = candidate();
    const baseline = base({
      reference_mode, coverage: completeCoverage(),
      raw_reference: reference_mode === 'target_id' ? row.target_identity.id : row.source_reference,
    });
    const invalidFields = [
      ['enumeration_status', [undefined, null, 'partial', 'failed', 'unknown', 'COMPLETE', 'complete ', true, 1, {}]],
      ['parser_status', [undefined, null, 'partial', 'failed', 'unknown', 'SUCCESS', 'success ', true, 1, {}]],
      ['complete', [undefined, null, false, 'true', 1, [], {}]],
      ['truncated', [undefined, null, true, 'false', 0, [], {}]],
    ];
    const ids = new Set();
    for (const rows of [[row], []]) {
      const positive = compileLibraryDependencyObservation({...baseline, target_candidates: rows});
      const positiveState = rows.length === 1 ? 'resolved' : reference_mode === 'target_id' ? 'absent' : 'unknown';
      assert.equal(positive.resolution.state, positiveState, 'all four valid gates allow the baseline decision');
      assert.deepEqual(positive.resolution.target, rows.length === 1 ? row : null);
      assert.equal(positive.coverage.absent_authorized, positiveState === 'absent');
      ids.add(positive.observation_id);
      for (const [field, values] of invalidFields) {
        for (const value of values) {
          const coverage = {...baseline.coverage, [field]: value};
          if (value === undefined) delete coverage[field];
          const input = {...baseline, coverage, target_candidates: rows};
          const before = structuredClone(input);
          const result = compileLibraryDependencyObservation(input);
          const context = `${field}=${JSON.stringify(value)}, candidates=${rows.length}`;
          assert.equal(result.resolution.state, 'unknown', context);
          assert.equal(result.resolution.target, null, context);
          assert.equal(result.coverage.absent_authorized, false, context);
          assert.deepEqual(result.coverage, {...coverage, absent_authorized: false});
          assert.deepEqual(result.resolution.candidates, rows);
          assert.deepEqual(result.resolution.evidence, rows.length === 1 ? row.evidence : []);
          assert.deepEqual(result.verification, positive.verification);
          assert.equal(result.verification.state, 'candidate-unreviewed');
          assert.equal(result.verification.equivalence, 'not-verified');
          assert.equal(result.verification.engineering_verified, false);
          assert.deepEqual(compileLibraryDependencyObservation(input), result);
          assert.deepEqual(compileLibraryDependencyObservation(JSON.parse(JSON.stringify(input))), result);
          assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
          assert.deepEqual(input, before);
          ids.add(result.observation_id);
        }
      }
    }
    assert.equal(ids.size, 1, 'inventory gates and candidate presence do not change the observation identity');
    const otherMode = reference_mode === 'target_id' ? 'source_id_mapping' : 'target_id';
    assert.notEqual(compileLibraryDependencyObservation({...baseline, reference_mode: otherMode}).observation_id,
      [...ids][0], 'the mode remains part of the observation identity');
  });
}

test('keeps matching candidates unknown unless inventory enumeration is complete', () => {
  for (const coverage of [
    {...completeCoverage(), enumeration_status: 'partial', complete: false},
    {...completeCoverage(), enumeration_status: 'complete', complete: false},
  ]) {
    const row = candidate();
    const result = compileLibraryDependencyObservation(base({coverage, target_candidates: [row]}));
    assert.equal(result.resolution.state, 'unknown');
    assert.equal(result.resolution.target, null);
    assert.deepEqual(result.resolution.candidates, [row]);
    assert.deepEqual(result.resolution.evidence, row.evidence);
    assert.equal(result.coverage.absent_authorized, false);
    assert.equal(result.verification.state, 'candidate-unreviewed');
    assert.equal(result.verification.equivalence, 'not-verified');
    assert.equal(result.verification.engineering_verified, false);
  }
});

for (const property of ['data', 'getter']) {
  test(`rejects non-enumerable target namespace binding ${property}`, () => {
    const coverage = completeCoverage();
    const row = candidate();
    const scenarios = [
      {target_candidates: [], reference_mode: 'target_id', raw_reference: 'sym-1', state: 'absent'},
      {target_candidates: [row], reference_mode: 'target_id', raw_reference: 'sym-1', state: 'resolved'},
      {target_candidates: [row], reference_mode: 'source_id_mapping', raw_reference: row.source_reference, state: 'resolved'},
    ];
    for (const {state, ...overrides} of scenarios) {
      const input = base({coverage, ...overrides});
      const result = compileLibraryDependencyObservation(input);
      assert.equal(result.resolution.state, state);
      assert.deepEqual(result.target_namespace, targetNamespace);

      for (const field of ['namespace_id', 'snapshot_id', 'revision', 'root_sha256']) {
        let reads = 0;
        const target_namespace = {...targetNamespace};
        const value = target_namespace[field];
        const descriptor = property === 'data' ? {value} : {
          get() { reads++; return value; },
        };
        Object.defineProperty(target_namespace, field, {...descriptor, enumerable: false});
        assert.throws(() => compileLibraryDependencyObservation({...input, target_namespace}),
          {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'},
          `${state}, ${overrides.reference_mode}, ${field}`);
        assert.equal(reads, 0);
      }
    }
  });
}

test('resolved and absent require an explicit inventory identity', () => {
  for (const inventoryId of [undefined, null, '', '   ', 12]) {
    const coverage = completeCoverage({inventory_id: inventoryId});
    if (inventoryId === undefined) delete coverage.inventory_id;
    const row = candidate();
    for (const mode of ['target_id', 'source_id_mapping']) {
      const result = compileLibraryDependencyObservation(base({
        coverage, target_candidates: [row], reference_mode: mode,
        raw_reference: mode === 'target_id' ? row.target_identity.id : row.source_reference,
      }));
      assert.equal(result.resolution.state, 'unknown', `${mode}: ${inventoryId}`);
      assert.equal(result.resolution.target, null);
      assert.deepEqual(result.resolution.candidates, [row]);
      assert.deepEqual(result.resolution.evidence, row.evidence);
      assert.equal(result.coverage.absent_authorized, false);
      assert.equal(result.verification.state, 'candidate-unreviewed');
      assert.equal(result.verification.engineering_verified, false);
    }
    const absent = compileLibraryDependencyObservation(base({coverage}));
    assert.equal(absent.resolution.state, 'unknown');
    assert.equal(absent.resolution.target, null);
    assert.equal(absent.coverage.absent_authorized, false);
  }
});

test('a document candidate must locate the same document ID and type', () => {
  for (const kind of ['DEVICE', 'SYMBOL', 'FOOTPRINT']) {
    const documentId = `document-${kind}`;
    const documentLocator = {document_id: documentId, document_type: kind};
    const input = base({
      dependency_kind: kind, raw_reference: documentId,
      coverage: completeCoverage({supported_dependency_kinds: [kind]}),
    });
    const resolve = target_locator => compileLibraryDependencyObservation({
      ...input,
      target_candidates: [candidate({
        dependency_kind: kind, target_identity: {id: documentId, kind}, target_locator,
      })],
    });
    const resolved = resolve(documentLocator);
    assert.equal(resolved.resolution.state, 'resolved');
    assert.deepEqual(resolved.resolution.target.target_locator, documentLocator);

    for (const [target_locator, state] of [
      [{...documentLocator, document_id: 'another-document'}, 'conflict'],
      [{...documentLocator, document_type: 'ANOTHER_TYPE'}, 'conflict'],
      [{document_id: documentId}, 'unknown'],
      [{...documentLocator, document_id: ' '}, 'unknown'],
      [{...documentLocator, document_type: 12}, 'unknown'],
      [null, 'unknown'],
      [undefined, 'unknown'],
    ]) {
      const result = resolve(target_locator);
      assert.equal(result.resolution.state, state, `${kind}: ${JSON.stringify(target_locator)}`);
      assert.equal(result.resolution.target, null);
      assert.deepEqual(result.resolution.candidates[0].target_locator, target_locator);
      assert.deepEqual(result.resolution.evidence, candidate().evidence);
      assert.equal(result.coverage.absent_authorized, false);
    }
  }
});

test('a mapped subobject may retain a locator for its enclosing document', () => {
  const pin = candidate({
    dependency_kind: 'PIN', source_reference: 'source-pin-1',
    target_identity: {id: 'target-pin-1', kind: 'PIN'},
    target_locator: {document_id: 'symbol-1', document_type: 'SYMBOL', atom_id: 'target-pin-1'},
  });
  const result = compileLibraryDependencyObservation(base({
    dependency_kind: 'PIN', raw_reference: pin.source_reference, reference_mode: 'source_id_mapping',
    coverage: completeCoverage({supported_dependency_kinds: ['PIN']}),
    target_candidates: [pin],
  }));
  assert.equal(result.resolution.state, 'resolved');
  assert.deepEqual(result.resolution.target, pin);
});

test('matching candidates require exact target snapshot, revision and root digest binding', () => {
  for (const missing of ['snapshot_id', 'revision', 'root_sha256']) {
    const row = candidate();
    row[missing] = null;
    const result = compileLibraryDependencyObservation(base({target_candidates: [row]}));
    assert.equal(result.resolution.state, 'unknown', `missing ${missing}`);
    assert.equal(result.resolution.candidates.length, 1, 'unbound candidate remains inspectable');
    assert.equal(result.resolution.evidence[0].evidence_id, 'evidence-1');
  }
  for (const [field, value] of [
    ['snapshot_id', 'stale-snapshot'], ['revision', 'stale-revision'], ['root_sha256', sha('d')],
  ]) {
    const result = compileLibraryDependencyObservation(base({target_candidates: [candidate({[field]: value})]}));
    assert.equal(result.resolution.state, 'conflict', `mismatched ${field}`);
    assert.equal(result.resolution.candidates.length, 1, 'conflicting candidate remains inspectable');
    assert.equal(result.resolution.evidence[0].evidence_id, 'evidence-1');
  }
});
test('matching candidate conflicts with coverage snapshot, revision or root digest', () => {
  for (const [field, value] of [
    ['target_snapshot_id', 'other-snapshot'], ['target_revision', 'other-revision'], ['target_root_sha256', sha('d')],
  ]) {
    const result = compileLibraryDependencyObservation(base({
      target_candidates: [candidate()], coverage: {...base().coverage, [field]: value},
    }));
    assert.equal(result.resolution.state, 'conflict', `mismatched ${field}`);
    assert.equal(result.resolution.candidates.length, 1, 'conflicting candidate remains inspectable');
    assert.equal(result.resolution.evidence[0].evidence_id, 'evidence-1');
  }
  for (const field of ['target_snapshot_id', 'target_revision', 'target_root_sha256']) {
    const coverage = {...base().coverage};
    delete coverage[field];
    const result = compileLibraryDependencyObservation(base({target_candidates: [candidate()], coverage}));
    assert.equal(result.resolution.state, 'unknown', `missing coverage ${field}`);
    assert.equal(result.resolution.candidates.length, 1, 'unbound candidate remains inspectable');
    assert.equal(result.resolution.evidence[0].evidence_id, 'evidence-1');
  }
});

test('preserves same-reference candidates from other namespaces without resolving them', () => {
  const outside = candidate({namespace_id: 'different-library'});
  const result = compileLibraryDependencyObservation(base({
    target_candidates: [outside], coverage: completeCoverage(),
  }));
  assert.equal(result.resolution.state, 'absent', 'complete inventory only establishes absence inside its namespace');
  assert.equal(result.resolution.target, null);
  assert.deepEqual(result.resolution.candidates, [outside], 'out-of-namespace candidate remains inspectable');
  assert.equal(result.resolution.evidence[0].evidence_id, 'evidence-1');
});
for (const reference_mode of ['target_id', 'source_id_mapping']) {
  test(`foreign namespace candidates retain evidence without changing local decisions: ${reference_mode}`, () => {
    const ids = [];
    for (const complete of [false, true]) {
      for (const [label, defect, reboundState] of [
        ['stale', {revision: 'foreign-revision'}, 'conflict'],
        ['unbound', {revision: null}, 'unknown'],
        ['wrong-kind', {dependency_kind: 'FOOTPRINT',
          target_identity: {id: 'sym-1', kind: 'FOOTPRINT'},
          target_locator: {document_id: 'sym-1', document_type: 'FOOTPRINT'}}, 'conflict'],
      ]) {
        const current = candidate({evidence: [{evidence_id: 'current'}]});
        const outside = candidate({...defect, namespace_id: 'other-library',
          evidence: [{evidence_id: `foreign-${label}`}]});
        for (const [rows, evidenceIds, hasCurrent] of [
          [[outside], [`foreign-${label}`], false],
          [[outside, current], [`foreign-${label}`, 'current'], true],
          [[current, outside], ['current', `foreign-${label}`], true],
        ]) {
          const foreignState = !complete ? 'unknown' : hasCurrent ? 'resolved'
            : reference_mode === 'target_id' ? 'absent' : 'unknown';
          const reboundRows = rows.map(row => row === outside
            ? {...row, namespace_id: targetNamespace.namespace_id} : row);
          for (const [target_candidates, expectedState] of [
            [rows, foreignState], [reboundRows, reboundState],
          ]) {
            const input = base({reference_mode,
              raw_reference: reference_mode === 'target_id' ? 'sym-1' : 'sym-source-1',
              coverage: complete ? completeCoverage() : base().coverage, target_candidates});
            const before = structuredClone(input);
            const result = compileLibraryDependencyObservation(input);
            assert.equal(result.resolution.state, expectedState, label);
            assert.deepEqual(result.resolution.target, expectedState === 'resolved' ? current : null);
            assert.equal(result.coverage.absent_authorized, expectedState === 'absent');
            assert.deepEqual(result.resolution.candidates, target_candidates);
            assert.deepEqual(result.resolution.evidence.map(row => row.evidence_id), evidenceIds);
            assert.equal(result.verification.state, 'candidate-unreviewed');
            assert.equal(result.verification.equivalence, 'not-verified');
            assert.equal(result.verification.engineering_verified, false);
            assert.deepEqual(compileLibraryDependencyObservation(input), result);
            assert.deepEqual(compileLibraryDependencyObservation(JSON.parse(JSON.stringify(input))), result);
            assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
            assert.deepEqual(input, before);
            ids.push(result.observation_id);
          }
        }
      }
    }
    assert.equal(new Set(ids).size, 1);
  });
}

test('does not infer absent from an incomplete or unbound inventory', () => {
  const partial = compileLibraryDependencyObservation(base());
  assert.equal(partial.resolution.state, 'unknown');
  assert.equal(partial.coverage.absent_authorized, false);
  const wrongNamespace = compileLibraryDependencyObservation(base({
    coverage: completeCoverage({target_namespace_id: 'other-library'}),
  }));
  assert.equal(wrongNamespace.resolution.state, 'unknown');
  assert.equal(wrongNamespace.coverage.absent_authorized, false);
});

test('emits absent only for exact target-id lookup with complete supported coverage', () => {
  const result = compileLibraryDependencyObservation(base({coverage: completeCoverage()}));
  assert.equal(result.resolution.state, 'absent');
  assert.equal(result.coverage.absent_authorized, true);
});

test('inventory without target snapshot/revision binding cannot establish absence', () => {
  const result = compileLibraryDependencyObservation(base({
    coverage: completeCoverage({target_snapshot_id: null, target_revision: null}),
  }));
  assert.equal(result.resolution.state, 'unknown');
  assert.equal(result.coverage.absent_authorized, false);
});

test('does not infer absent from source-to-target mapping miss even with full inventory', () => {
  const result = compileLibraryDependencyObservation(base({
    reference_mode: 'source_id_mapping', raw_reference: 'source-symbol-id', coverage: completeCoverage(),
  }));
  assert.equal(result.resolution.state, 'unknown');
  assert.equal(result.coverage.absent_authorized, false);
});

test('keeps multiple matches ambiguous and preserves all candidates', () => {
  const result = compileLibraryDependencyObservation(base({target_candidates: [
    candidate(), candidate({target_locator: {document_id: 'sym-1-copy', document_type: 'SYMBOL'}}),
  ]}));
  assert.equal(result.resolution.state, 'ambiguous');
  assert.equal(result.resolution.candidates.length, 2);
});

test('mixed stale, unbound and current candidates retain evidence and conflict priority', () => {
  const unbound = candidate({revision: null, evidence: [{evidence_id: 'unbound'}]});
  const current = candidate({evidence: [{evidence_id: 'current'}]});
  const stale = candidate({revision: 'stale', evidence: [{evidence_id: 'stale'}]});
  const candidates = [unbound, current, stale];
  const mixed = compileLibraryDependencyObservation(base({target_candidates: candidates}));
  assert.equal(mixed.resolution.state, 'conflict');
  assert.equal(mixed.resolution.target, null);
  assert.deepEqual(mixed.resolution.candidates, candidates);
  assert.deepEqual(mixed.resolution.evidence.map(row => row.evidence_id), ['unbound', 'current', 'stale']);

  const withoutStale = compileLibraryDependencyObservation(base({target_candidates: [unbound, current]}));
  assert.equal(withoutStale.resolution.state, 'unknown');
  assert.equal(withoutStale.resolution.target, null);
});

for (const reference_mode of ['target_id', 'source_id_mapping']) {
  test(`candidate order preserves conflict priority and evidence order: ${reference_mode}`, () => {
    const ids = [];
    for (const complete of [false, true]) {
      const current = candidate({evidence: [{evidence_id: 'current'}]});
      const unbound = candidate({revision: null, evidence: [{evidence_id: 'unbound'}]});
      const stale = candidate({revision: 'stale', evidence: [{evidence_id: 'stale'}]});
      const permutations = [
        [current, unbound, stale], [current, stale, unbound],
        [unbound, current, stale], [unbound, stale, current],
        [stale, current, unbound], [stale, unbound, current],
      ];
      const cases = [
        ...permutations.map(rows => [rows, 'conflict']),
        [[unbound, current], 'unknown'],
        [[current], complete ? 'resolved' : 'unknown'],
      ];
      for (const [target_candidates, expectedState] of cases) {
        const input = base({reference_mode,
          raw_reference: reference_mode === 'target_id' ? 'sym-1' : 'sym-source-1',
          target_candidates, coverage: complete ? completeCoverage() : base().coverage});
        const before = structuredClone(input);
        const result = compileLibraryDependencyObservation(input);
        assert.equal(result.resolution.state, expectedState);
        assert.deepEqual(result.resolution.target, expectedState === 'resolved' ? current : null);
        assert.equal(result.coverage.absent_authorized, false);
        assert.deepEqual(result.resolution.candidates, target_candidates);
        assert.deepEqual(result.resolution.evidence, target_candidates.flatMap(row => row.evidence));
        assert.equal(result.verification.state, 'candidate-unreviewed');
        assert.equal(result.verification.equivalence, 'not-verified');
        assert.equal(result.verification.engineering_verified, false);
        assert.deepEqual(compileLibraryDependencyObservation(input), result);
        assert.deepEqual(compileLibraryDependencyObservation(JSON.parse(JSON.stringify(input))), result);
        assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
        assert.deepEqual(input, before);
        ids.push(result.observation_id);
      }
    }
    assert.equal(new Set(ids).size, 1);
  });
}

test('marks a matching identity with the wrong kind as a conflict', () => {
  const result = compileLibraryDependencyObservation(base({target_candidates: [
    candidate({target_identity: {id: 'sym-1', kind: 'FOOTPRINT'}}),
  ]}));
  assert.equal(result.resolution.state, 'conflict');
  assert.equal(result.resolution.target, null);
});

test('unsupported kinds stay unsupported even when a matching candidate is supplied', () => {
  const result = compileLibraryDependencyObservation(base({
    dependency_kind: 'MODEL3D',
    target_candidates: [candidate({dependency_kind: 'MODEL3D', target_identity: {id: 'model-1', kind: 'MODEL3D'}})],
  }));
  assert.equal(result.resolution.state, 'unsupported');
  assert.equal(result.coverage.absent_authorized, false);
});

test('missing, empty, null and malformed source references remain distinguishable and unresolved', () => {
  const makeCases = [
    [() => {const row = base({coverage: completeCoverage()}); delete row.raw_reference; return row;}, 'missing-reference'],
    [() => base({raw_reference: '', coverage: completeCoverage()}), 'empty-reference'],
    [() => base({raw_reference: null, coverage: completeCoverage()}), 'invalid-reference'],
    [() => base({raw_reference: 12, coverage: completeCoverage()}), 'invalid-reference'],
  ];
  for (const [makeInput, expectedObservation] of makeCases) {
    const result = compileLibraryDependencyObservation(makeInput());
    assert.equal(result.observation_state, expectedObservation);
    assert.equal(result.resolution.state, 'unknown');
    assert.equal(result.coverage.absent_authorized, false);
  }
});

for (const reference_mode of ['target_id', 'source_id_mapping']) {
  test(`raw reference omission, explicit null and empty string retain distinct identity contracts: ${reference_mode}`, () => {
    for (const coverage of [base().coverage, completeCoverage()]) {
      for (const withCandidate of [false, true]) {
        const results = [
          ['omitted', 'missing-reference', null],
          ['explicit null', 'invalid-reference', null],
          ['empty string', 'empty-reference', ''],
        ].map(([label, expectedState, expectedOutput]) => {
          const input = base({
            reference_mode, coverage, raw_reference: expectedOutput,
            target_candidates: withCandidate ? [candidate({source_reference: expectedOutput})] : [],
          });
          if (label === 'omitted') delete input.raw_reference;
          const before = structuredClone(input);
          const result = compileLibraryDependencyObservation(input);
          assert.equal(result.observation_state, expectedState, label);
          assert.equal(result.raw_reference, expectedOutput, label);
          assert.equal(Object.hasOwn(result, 'raw_reference'), true, label);
          assert.equal(result.resolution.state, 'unknown', label);
          assert.equal(result.resolution.target, null, label);
          assert.equal(result.coverage.absent_authorized, false, label);
          assert.equal(result.verification.state, 'candidate-unreviewed', label);
          assert.equal(result.verification.equivalence, 'not-verified', label);
          assert.equal(result.verification.engineering_verified, false, label);
          assert.deepEqual(JSON.parse(JSON.stringify(result)), result, label);
          assert.deepEqual(compileLibraryDependencyObservation(input), result, label);
          assert.deepEqual(compileLibraryDependencyObservation(JSON.parse(JSON.stringify(input))), result, label);
          assert.deepEqual(input, before, label);
          return result;
        });
        assert.equal(new Set(results.map(result => result.observation_id)).size, 3);
      }
    }
  });
}

for (const reference_mode of ['target_id', 'source_id_mapping']) {
  test(`raw reference whitespace-only literals remain invalid and distinct from empty: ${reference_mode}`, () => {
    for (const coverage of [base().coverage, completeCoverage()]) {
      for (const withCandidate of [false, true]) {
        const ids = [];
        for (const [raw_reference, expectedState] of [
          ['', 'empty-reference'], [' ', 'invalid-reference'],
          ['\t\r\n', 'invalid-reference'], ['\u00a0', 'invalid-reference'],
        ]) {
          const input = base({reference_mode, coverage, raw_reference,
            target_candidates: withCandidate ? [candidate({source_reference: raw_reference})] : []});
          const before = structuredClone(input);
          const result = compileLibraryDependencyObservation(input);
          assert.equal(result.observation_state, expectedState);
          assert.equal(result.raw_reference, raw_reference);
          assert.equal(result.resolution.state, 'unknown');
          assert.equal(result.resolution.target, null);
          assert.equal(result.coverage.absent_authorized, false);
          assert.equal(result.verification.state, 'candidate-unreviewed');
          assert.equal(result.verification.equivalence, 'not-verified');
          assert.equal(result.verification.engineering_verified, false);
          assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
          assert.deepEqual(compileLibraryDependencyObservation(input), result);
          assert.deepEqual(compileLibraryDependencyObservation(JSON.parse(JSON.stringify(input))), result);
          assert.deepEqual(input, before);
          ids.push(result.observation_id);
        }
        assert.equal(new Set(ids).size, 4);
      }
    }
  });
}

for (const reference_mode of ['target_id', 'source_id_mapping']) {
  test(`raw reference nonblank whitespace preserves exact lookup and identity: ${reference_mode}`, () => {
    const cleanReference = reference_mode === 'target_id' ? 'sym-1' : 'sym-source-1';
    for (const coverage of [base().coverage, completeCoverage()]) {
      const clean = compileLibraryDependencyObservation(base({reference_mode, coverage,
        raw_reference: cleanReference, target_candidates: [candidate()]}));
      assert.equal(clean.observation_state, 'observed');
      assert.equal(clean.resolution.state, coverage.complete ? 'resolved' : 'unknown');
      const referenceIds = new Set([clean.observation_id]);
      for (const raw_reference of [
        ` ${cleanReference}`, `${cleanReference} `, `\t${cleanReference}\n`, `\u00a0${cleanReference}\u00a0`,
      ]) {
        const exact = candidate({
          ...(reference_mode === 'target_id'
            ? {target_identity: {id: raw_reference, kind: 'SYMBOL'},
              target_locator: {document_id: raw_reference, document_type: 'SYMBOL'}}
            : {source_reference: raw_reference}),
          evidence: [{evidence_id: 'exact-padded-reference'}],
        });
        const ids = [];
        for (const [label, rows, completeState, expectedCandidates] of [
          ['normalized only', [candidate()], reference_mode === 'target_id' ? 'absent' : 'unknown', []],
          ['exact only', [exact], 'resolved', [exact]],
          ['normalized and exact', [candidate(), exact], 'resolved', [exact]],
        ]) {
          const input = base({reference_mode, coverage, raw_reference, target_candidates: rows});
          const before = structuredClone(input);
          const result = compileLibraryDependencyObservation(input);
          const expectedState = coverage.complete ? completeState : 'unknown';
          assert.equal(result.observation_state, 'observed', label);
          assert.equal(result.raw_reference, raw_reference, label);
          assert.equal(result.resolution.state, expectedState, label);
          assert.equal(result.resolution.reference_mode, reference_mode, label);
          assert.deepEqual(result.resolution.candidates, expectedCandidates, label);
          assert.deepEqual(result.resolution.evidence,
            label === 'normalized only' ? [] : [{evidence_id: 'exact-padded-reference'}], label);
          assert.deepEqual(result.resolution.target, expectedState === 'resolved' ? exact : null, label);
          assert.equal(result.coverage.absent_authorized, expectedState === 'absent', label);
          assert.equal(result.verification.state, 'candidate-unreviewed', label);
          assert.equal(result.verification.equivalence, 'not-verified', label);
          assert.equal(result.verification.engineering_verified, false, label);
          assert.deepEqual(JSON.parse(JSON.stringify(result)), result, label);
          assert.deepEqual(compileLibraryDependencyObservation(input), result, label);
          assert.deepEqual(compileLibraryDependencyObservation(JSON.parse(JSON.stringify(input))), result, label);
          assert.deepEqual(input, before, label);
          ids.push(result.observation_id);
        }
        assert.equal(new Set(ids).size, 1);
        referenceIds.add(ids[0]);
      }
      assert.equal(referenceIds.size, 5);
    }
  });
}

test('compilation is deterministic for identical input and does not mutate input', () => {
  const input = base({target_candidates: [candidate()]});
  const before = structuredClone(input);
  const first = compileLibraryDependencyObservation(input);
  assert.deepEqual(first, compileLibraryDependencyObservation(input));
  assert.deepEqual(input, before);
});

test('rejects missing provenance identities rather than fabricating locators', () => {
  assert.throws(() => compileLibraryDependencyObservation(base({source_locator: {...locator, source_sha256: ''}})));
  assert.throws(() => compileLibraryDependencyObservation(base({owner: {id: '', kind: 'device'}})));
});

test('rejects invalid reference modes instead of silently choosing target-id lookup', () => {
  for (const reference_mode of [null, '', 'unknown', 'TARGET_ID', 0, false, {}, []]) {
    for (const target_candidates of [[], [candidate()]]) {
      for (const coverage of [completeCoverage(), base().coverage]) {
        const input = base({reference_mode, target_candidates, coverage});
        const before = structuredClone(input);
        assert.throws(() => compileLibraryDependencyObservation(input),
          /Unsupported dependency reference mode/,
          `${JSON.stringify(reference_mode)}, ${target_candidates.length}, ${coverage.enumeration_status}`);
        assert.deepEqual(input, before);
      }
    }
  }
});

test('omitted, undefined and explicit reference modes preserve lookup semantics', () => {
  for (const modeInput of ['omitted', undefined, 'target_id', 'source_id_mapping']) {
    for (const target_candidates of [[], [candidate()]]) {
      for (const coverage of [completeCoverage(), base().coverage]) {
        const mapping = modeInput === 'source_id_mapping';
        const input = base({
          reference_mode: modeInput, target_candidates, coverage,
          raw_reference: mapping ? 'sym-source-1' : 'sym-1',
        });
        if (modeInput === 'omitted') delete input.reference_mode;
        const before = structuredClone(input);
        const result = compileLibraryDependencyObservation(input);
        const expectedState = coverage.complete === true
          ? (target_candidates.length ? 'resolved' : mapping ? 'unknown' : 'absent')
          : 'unknown';
        assert.equal(result.resolution.reference_mode, mapping ? 'source_id_mapping' : 'target_id');
        assert.equal(result.resolution.state, expectedState);
        assert.equal(result.coverage.absent_authorized, expectedState === 'absent');
        assert.deepEqual(result.resolution.target, expectedState === 'resolved' ? target_candidates[0] : null);
        assert.deepEqual(result.resolution.candidates, target_candidates);
        assert.equal(result.verification.state, 'candidate-unreviewed');
        assert.equal(result.verification.equivalence, 'not-verified');
        assert.equal(result.verification.engineering_verified, false);
        assert.deepEqual(input, before);
      }
    }
  }
});

for (const reference_mode of ['target_id', 'source_id_mapping']) {
  test(`reference mode isolates cross-field candidates and their defects: ${reference_mode}`, () => {
    const raw_reference = 'lookup-key';
    const ids = [];
    for (const complete of [false, true]) {
      for (const [label, defect, switchedState] of [
        ['current', {}, complete ? 'resolved' : 'unknown'],
        ['stale', {revision: 'other-revision'}, 'conflict'],
        ['unbound', {revision: null}, 'unknown'],
        ['wrong-kind', {dependency_kind: 'FOOTPRINT'}, 'conflict'],
      ]) {
        const activeId = reference_mode === 'target_id' ? raw_reference : 'mapped-symbol';
        const inactiveId = reference_mode === 'target_id' ? 'other-symbol' : raw_reference;
        const active = candidate({target_identity: {id: activeId, kind: 'SYMBOL'},
          target_locator: {document_id: activeId, document_type: 'SYMBOL'},
          source_reference: reference_mode === 'source_id_mapping' ? raw_reference : 'other-source',
          evidence: [{evidence_id: 'active-field'}]});
        const inactive = candidate({...defect, target_identity: {id: inactiveId, kind: 'SYMBOL'},
          target_locator: {document_id: inactiveId, document_type: 'SYMBOL'},
          source_reference: reference_mode === 'target_id' ? raw_reference : 'other-source',
          evidence: [{evidence_id: `inactive-${label}`}]});
        for (const [target_candidates, hasActive] of [
          [[inactive], false], [[active, inactive], true], [[inactive, active], true],
        ]) {
          const input = base({reference_mode, raw_reference, target_candidates,
            coverage: complete ? completeCoverage() : base().coverage});
          const before = structuredClone(input);
          const expectedState = !complete ? 'unknown' : hasActive ? 'resolved'
            : reference_mode === 'target_id' ? 'absent' : 'unknown';
          const result = compileLibraryDependencyObservation(input);
          const switchedInput = {...input,
            reference_mode: reference_mode === 'target_id' ? 'source_id_mapping' : 'target_id'};
          const switchedBefore = structuredClone(switchedInput);
          const switched = compileLibraryDependencyObservation(switchedInput);
          for (const [observation, expected, row, sourceInput] of [
            [result, expectedState, hasActive ? active : null, input],
            [switched, switchedState, inactive, switchedInput],
          ]) {
            assert.equal(observation.resolution.state, expected, label);
            assert.equal(observation.resolution.reference_mode, sourceInput.reference_mode);
            assert.deepEqual(observation.resolution.candidates, row ? [row] : []);
            assert.deepEqual(observation.resolution.evidence, row ? row.evidence : []);
            assert.deepEqual(observation.resolution.target, expected === 'resolved' ? row : null);
            assert.equal(observation.coverage.absent_authorized, expected === 'absent');
            assert.equal(observation.verification.state, 'candidate-unreviewed');
            assert.equal(observation.verification.equivalence, 'not-verified');
            assert.equal(observation.verification.engineering_verified, false);
            assert.deepEqual(compileLibraryDependencyObservation(sourceInput), observation);
            assert.deepEqual(compileLibraryDependencyObservation(JSON.parse(JSON.stringify(sourceInput))), observation);
            assert.deepEqual(JSON.parse(JSON.stringify(observation)), observation);
          }
          assert.notEqual(result.observation_id, switched.observation_id);
          assert.deepEqual(input, before);
          assert.deepEqual(switchedInput, switchedBefore);
          ids.push(result.observation_id);
        }
      }
    }
    assert.equal(new Set(ids).size, 1);
  });
}

test('rejects non-array candidate collections instead of compiling an empty inventory', () => {
  for (const target_candidates of [null, {}, '', 'not-an-array', false, 0]) {
    for (const reference_mode of ['target_id', 'source_id_mapping']) {
      for (const coverage of [completeCoverage(), base().coverage]) {
        const input = base({coverage, target_candidates, reference_mode});
        const before = structuredClone(input);
        assert.throws(() => compileLibraryDependencyObservation(input),
          /Target candidates must carry explicit kind, namespace and identity/,
          `${JSON.stringify(target_candidates)}, ${reference_mode}, ${coverage.enumeration_status}`);
        assert.deepEqual(input, before);
      }
    }
  }
});

for (const [shape, makeCandidates] of [
  ['only hole', () => Array(1)],
  ['trailing hole', () => Object.assign(Array(2), {0: candidate()})],
  ['leading hole', () => Object.assign(Array(2), {1: candidate()})],
]) {
  for (const reference_mode of ['target_id', 'source_id_mapping']) {
    for (const coverage of [completeCoverage(), base().coverage]) {
      test(`rejects sparse candidate entries: ${shape}, ${reference_mode}, ${coverage.enumeration_status}`, () => {
        const input = base({
          coverage, reference_mode, target_candidates: makeCandidates(),
          raw_reference: reference_mode === 'source_id_mapping' ? 'sym-source-1' : 'sym-1',
        });
        const before = structuredClone(input);
        assert.throws(() => compileLibraryDependencyObservation(input),
          /Target candidates must carry explicit kind, namespace and identity/);
        assert.deepEqual(input, before);
      });
    }
  }
}

test('omitted, undefined and empty candidate collections retain conservative lookup states', () => {
  for (const candidateInput of ['omitted', undefined, []]) {
    for (const reference_mode of ['target_id', 'source_id_mapping']) {
      for (const coverage of [completeCoverage(), base().coverage]) {
        const input = base({coverage, reference_mode, target_candidates: candidateInput});
        if (candidateInput === 'omitted') delete input.target_candidates;
        const before = structuredClone(input);
        const result = compileLibraryDependencyObservation(input);
        const absent = reference_mode === 'target_id' && coverage.complete === true;
        assert.equal(result.resolution.state, absent ? 'absent' : 'unknown');
        assert.equal(result.coverage.absent_authorized, absent);
        assert.equal(result.resolution.target, null);
        assert.deepEqual(result.resolution.candidates, []);
        assert.deepEqual(result.resolution.evidence, []);
        assert.equal(result.verification.state, 'candidate-unreviewed');
        assert.equal(result.verification.engineering_verified, false);
        assert.deepEqual(input, before);
      }
    }
  }
});

test('rejects unsupported input discriminators before compiling a v1 observation', () => {
  for (const [field, values] of [
    ['schema_version', [2, 0, '1', null, true, {}, []]],
    ['kind', ['other-input', 'jlceda-library-dependency-observation', '', null, 1, {}, []]],
  ]) {
    for (const value of values) {
      for (const target_candidates of [[], [candidate()]]) {
        const input = base({coverage: completeCoverage(), target_candidates, [field]: value});
        const before = structuredClone(input);
        assert.throws(() => compileLibraryDependencyObservation(input),
          /Unsupported dependency observation input schema version or kind/,
          `${field}: ${JSON.stringify(value)}, candidates: ${target_candidates.length}`);
        assert.deepEqual(input, before);
      }
    }
  }
});

test('accepts v1 input discriminators and legacy omissions independently', () => {
  for (const omitted of [[], ['schema_version'], ['kind'], ['schema_version', 'kind']]) {
    const input = base({coverage: completeCoverage(), target_candidates: [candidate()]});
    for (const field of omitted) delete input[field];
    const result = compileLibraryDependencyObservation(input);
    assert.equal(result.schema_version, 1);
    assert.equal(result.kind, 'jlceda-library-dependency-observation');
    assert.equal(result.resolution.state, 'resolved');
    assert.equal(result.verification.state, 'candidate-unreviewed');
    assert.equal(result.verification.engineering_verified, false);
  }
});

for (const field of ['schema_version', 'kind']) {
  for (const enumerable of [false, true]) {
    for (const accessor of ['getter', 'throwing getter', 'setter']) {
      test(`rejects input discriminator accessor before reads: ${field}, enumerable=${enumerable}, ${accessor}`, () => {
        for (const target_candidates of [[], [candidate()]]) {
          const input = base({coverage: completeCoverage(), target_candidates});
          const value = input[field];
          let calls = 0;
          const descriptor = accessor === 'setter' ? {set() { calls++; }} : {
            get() {
              calls++;
              if (accessor === 'throwing getter') throw new Error('Discriminator getter executed.');
              return value;
            },
          };
          Object.defineProperty(input, field, {...descriptor, enumerable, configurable: true});
          const before = Object.getOwnPropertyDescriptors(input);
          assert.throws(() => compileLibraryDependencyObservation(input),
            {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
          assert.equal(calls, 0);
          assert.deepEqual(Object.getOwnPropertyDescriptors(input), before);
        }
      });
    }
  }
}

test('input discriminator data properties and inherited omissions preserve v1 output', () => {
  for (const [coverage, target_candidates] of [
    [completeCoverage(), []], [completeCoverage(), [candidate()]],
    [base().coverage, [candidate()]],
    [completeCoverage({supported_dependency_kinds: []}), []],
  ]) {
    const expected = compileLibraryDependencyObservation(base({coverage, target_candidates}));
    for (const field of ['schema_version', 'kind']) {
      const input = base({coverage, target_candidates});
      Object.defineProperty(input, field, {enumerable: false});
      assert.deepEqual(compileLibraryDependencyObservation(input), expected);
      delete input[field];
      let reads = 0;
      const prototype = Object.create(null);
      Object.defineProperty(prototype, field, {
        get() { reads++; throw new Error('Inherited discriminator getter executed.'); },
      });
      Object.setPrototypeOf(input, prototype);
      assert.deepEqual(compileLibraryDependencyObservation(input), expected);
      assert.equal(reads, 0);
      assert.equal(Object.getPrototypeOf(input), prototype);
    }
    assert.equal(expected.verification.engineering_verified, false);
  }
});

for (const property of ['data', 'getter']) {
  test(`rejects non-enumerable source snapshot binding ${property}`, () => {
    const input = base();
    const result = compileLibraryDependencyObservation(input);
    assert.deepEqual(result.source_snapshot, input.source_snapshot);
    for (const field of ['namespace_id', 'snapshot_id', 'revision', 'root_sha256']) {
      const source_snapshot = {...input.source_snapshot};
      const value = source_snapshot[field];
      let reads = 0;
      const descriptor = property === 'data' ? {value} : {
        get() { reads++; return value; },
      };
      Object.defineProperty(source_snapshot, field, {...descriptor, enumerable: false});
      assert.throws(() => compileLibraryDependencyObservation({...input, source_snapshot}),
        {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'}, field);
      assert.equal(reads, 0);
    }
  });
}

for (const property of ['data', 'getter']) {
  test(`rejects non-enumerable source locator binding ${property}`, () => {
    const input = base();
    assert.deepEqual(compileLibraryDependencyObservation(input).source_locator, input.source_locator);
    for (const field of ['source_path', 'source_sha256', 'document_id', 'document_type', 'field_path']) {
      const source_locator = {...input.source_locator};
      const value = source_locator[field];
      let reads = 0;
      const descriptor = property === 'data' ? {value} : {
        get() { reads++; return value; },
      };
      Object.defineProperty(source_locator, field, {...descriptor, enumerable: false});
      assert.throws(() => compileLibraryDependencyObservation({...input, source_locator}),
        {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'}, field);
      assert.equal(reads, 0);
    }
  });
}


for (const property of ['data', 'getter']) {
  test(`rejects non-enumerable owner binding ${property}`, () => {
    const input = base();
    assert.deepEqual(compileLibraryDependencyObservation(input).owner, input.owner);
    for (const field of ['id', 'kind']) {
      const owner = {...input.owner};
      const value = owner[field];
      let reads = 0;
      const descriptor = property === 'data' ? {value} : {
        get() { reads++; return value; },
      };
      Object.defineProperty(owner, field, {...descriptor, enumerable: false});
      assert.throws(() => compileLibraryDependencyObservation({...input, owner}),
        {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'}, field);
      assert.equal(reads, 0);
    }
  });
}

for (const property of ['data', 'getter']) {
  test(`rejects non-enumerable inventory coverage binding ${property}`, () => {
    const input = base({coverage: completeCoverage()});
    const fields = [
      'inventory_id', 'target_namespace_id', 'target_snapshot_id', 'target_revision',
      'target_root_sha256', 'enumeration_status', 'complete', 'truncated',
      'parser_status', 'supported_dependency_kinds',
    ];
    for (const field of fields) {
      const coverage = {...input.coverage};
      const value = coverage[field];
      let reads = 0;
      const descriptor = property === 'data' ? {value} : {
        get() { reads++; return value; },
      };
      Object.defineProperty(coverage, field, {...descriptor, enumerable: false});
      assert.throws(() => compileLibraryDependencyObservation({...input, coverage}),
        {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'}, field);
      assert.equal(reads, 0);
    }
  });
}

for (const field of [
  'inventory_id', 'target_namespace_id', 'target_snapshot_id', 'target_revision',
  'target_root_sha256', 'enumeration_status', 'complete', 'truncated',
  'parser_status', 'supported_dependency_kinds',
]) {
  test(`rejects enumerable inventory coverage accessor before reads: ${field}`, () => {
    for (const target_candidates of [[], [candidate()]]) {
      const coverage = completeCoverage();
      const value = coverage[field];
      let reads = 0;
      const get = () => { reads++; return value; };
      Object.defineProperty(coverage, field, {enumerable: true, configurable: true, get});
      assert.throws(() => compileLibraryDependencyObservation(base({coverage, target_candidates})),
        {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
      assert.equal(reads, 0);
      assert.equal(Object.getOwnPropertyDescriptor(coverage, field).get, get);
    }
  });
}

test('rejects inventory coverage container accessors before reads', () => {
  for (const inherited of [false, true]) {
    const input = base();
    const coverage = completeCoverage();
    const holder = inherited ? {} : input;
    let reads = 0;
    Object.defineProperty(holder, 'coverage', {
      enumerable: true, get() { reads++; return coverage; },
    });
    if (inherited) {
      delete input.coverage;
      Object.setPrototypeOf(input, holder);
    }
    assert.throws(() => compileLibraryDependencyObservation(input),
      {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
    assert.equal(reads, 0);
  }
});

test('rejects inventory coverage array accessors before reads', () => {
  const coverage = completeCoverage();
  let reads = 0;
  Object.defineProperty(coverage.supported_dependency_kinds, '0', {
    enumerable: true, get() { reads++; return 'SYMBOL'; },
  });
  assert.throws(() => compileLibraryDependencyObservation(base({coverage})),
    {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
  assert.equal(reads, 0);
});

test('plain inventory coverage preserves conservative states and observation identity', () => {
  const expectedId = compileLibraryDependencyObservation(base()).observation_id;
  for (const [coverage, target_candidates, expectedState] of [
    [completeCoverage(), [], 'absent'],
    [completeCoverage(), [candidate()], 'resolved'],
    [base().coverage, [candidate()], 'unknown'],
    [completeCoverage({supported_dependency_kinds: []}), [], 'unsupported'],
  ]) {
    const input = base({coverage, target_candidates});
    const before = structuredClone(input);
    const result = compileLibraryDependencyObservation(input);
    assert.equal(result.observation_id, expectedId);
    assert.equal(result.resolution.state, expectedState);
    assert.deepEqual(result.coverage, {...coverage, absent_authorized: expectedState === 'absent'});
    assert.equal(result.verification.engineering_verified, false);
    assert.deepEqual(input, before);
  }
});

test('raw reference identity rejects own symbol keys on arrays', () => {
  const reference = ['sym-1'];
  const input = base({raw_reference: {reference}});
  assert.deepEqual(compileLibraryDependencyObservation(input).raw_reference, input.raw_reference);

  let reads = 0;
  Object.defineProperty(reference, Symbol('metadata'), {get() { reads++; return 'metadata'; }});
  assert.throws(() => compileLibraryDependencyObservation(input),
    {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
  assert.equal(reads, 0);
});

test('raw reference identity rejects own symbol keys on plain records', () => {
  for (const prototype of [Object.prototype, null]) {
    const reference = Object.assign(Object.create(prototype), {id: 'sym-1'});
    const input = base({raw_reference: {reference}});
    assert.deepEqual(compileLibraryDependencyObservation(input).raw_reference, {reference: {id: 'sym-1'}});

    let reads = 0;
    Object.defineProperty(reference, Symbol('metadata'), {get() { reads++; return 'metadata'; }});
    assert.throws(() => compileLibraryDependencyObservation(input),
      {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
    assert.equal(reads, 0);
  }
});

test('raw reference must be enumerable when present', () => {
  const input = base({raw_reference: 'sym-1'});
  assert.equal(compileLibraryDependencyObservation(input).observation_state, 'observed');
  Object.defineProperty(input, 'raw_reference', {enumerable: false});
  assert.throws(() => compileLibraryDependencyObservation(input),
    {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
  delete input.raw_reference;
  assert.equal(compileLibraryDependencyObservation(input).observation_state, 'missing-reference');
});

test('reference mode must be enumerable when present', () => {
  const input = base({reference_mode: 'source_id_mapping'});
  assert.equal(compileLibraryDependencyObservation(input).resolution.reference_mode, 'source_id_mapping');
  Object.defineProperty(input, 'reference_mode', {enumerable: false});
  assert.throws(() => compileLibraryDependencyObservation(input),
    {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
  delete input.reference_mode;
  assert.equal(compileLibraryDependencyObservation(input).resolution.reference_mode, 'target_id');
});

test('dependency kind must be enumerable', () => {
  const input = base();
  assert.equal(compileLibraryDependencyObservation(input).dependency_kind, input.dependency_kind);
  Object.defineProperty(input, 'dependency_kind', {enumerable: false});
  assert.throws(() => compileLibraryDependencyObservation(input),
    {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
});

test('dependency relation must be enumerable', () => {
  const input = base();
  assert.equal(compileLibraryDependencyObservation(input).relation, input.relation);
  Object.defineProperty(input, 'relation', {enumerable: false});
  assert.throws(() => compileLibraryDependencyObservation(input),
    {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
});

test('source snapshot container must be enumerable', () => {
  const input = base();
  assert.deepEqual(compileLibraryDependencyObservation(input).source_snapshot, input.source_snapshot);
  Object.defineProperty(input, 'source_snapshot', {enumerable: false});
  assert.throws(() => compileLibraryDependencyObservation(input),
    {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
});

test('owner container must be enumerable', () => {
  const input = base();
  assert.deepEqual(compileLibraryDependencyObservation(input).owner, input.owner);
  Object.defineProperty(input, 'owner', {enumerable: false});
  assert.throws(() => compileLibraryDependencyObservation(input),
    {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
});

test('source locator container must be enumerable', () => {
  const input = base();
  assert.deepEqual(compileLibraryDependencyObservation(input).source_locator, input.source_locator);
  Object.defineProperty(input, 'source_locator', {enumerable: false});
  assert.throws(() => compileLibraryDependencyObservation(input),
    {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
});

test('target namespace container must be enumerable when supplied', () => {
  const input = base();
  assert.deepEqual(compileLibraryDependencyObservation(input).target_namespace, targetNamespace);
  Object.defineProperty(input, 'target_namespace', {enumerable: false});
  assert.throws(() => compileLibraryDependencyObservation(input),
    {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
});

test('coverage container must be enumerable', () => {
  const input = base();
  assert.doesNotThrow(() => compileLibraryDependencyObservation(input));
  Object.defineProperty(input, 'coverage', {enumerable: false});
  assert.throws(() => compileLibraryDependencyObservation(input),
    {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
});

test('root input rejects own Symbol keys regardless of enumerability', () => {
  const input = base();
  const key = Symbol('metadata');
  const expected = compileLibraryDependencyObservation(input);
  for (const enumerable of [false, true]) {
    Object.defineProperty(input, key, {value: 'synthetic', enumerable, configurable: true});
    assert.throws(() => compileLibraryDependencyObservation(input),
      {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
    delete input[key];
  }
  assert.deepEqual(compileLibraryDependencyObservation(input), expected);
});

test('root input rejects an own toJSON property without invoking it', () => {
  const input = base();
  const expected = compileLibraryDependencyObservation(input);
  let calls = 0;
  for (const descriptor of [
    {value() { calls++; return {}; }},
    {get() { calls++; return undefined; }},
  ]) {
    Object.defineProperty(input, 'toJSON', {...descriptor, configurable: true});
    assert.throws(() => compileLibraryDependencyObservation(input),
      {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
    assert.equal(calls, 0);
    delete input.toJSON;
  }
  assert.deepEqual(compileLibraryDependencyObservation(input), expected);
});

test('root input rejects inherited toJSON without invoking it', () => {
  const input = base();
  const expected = compileLibraryDependencyObservation(input);
  let calls = 0;
  const prototype = {};
  Object.setPrototypeOf(input, Object.create(prototype));
  assert.deepEqual(compileLibraryDependencyObservation(input), expected);
  for (const descriptor of [
    {value() { calls++; return {}; }},
    {get() { calls++; return undefined; }},
  ]) {
    Object.defineProperty(prototype, 'toJSON', {...descriptor, configurable: true});
    assert.throws(() => compileLibraryDependencyObservation(input),
      {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
    assert.equal(calls, 0);
  }
});

test('candidate records reject own Symbol keys regardless of enumerability', () => {
  const row = candidate();
  const input = base({target_candidates: [row], coverage: completeCoverage()});
  const key = Symbol('metadata');
  const expected = compileLibraryDependencyObservation(input);
  for (const enumerable of [false, true]) {
    Object.defineProperty(row, key, {value: 'synthetic', enumerable, configurable: true});
    assert.throws(() => compileLibraryDependencyObservation(input),
      {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
    delete row[key];
  }
  assert.deepEqual(compileLibraryDependencyObservation(input), expected);
});

test('candidate records reject own toJSON without invoking it', () => {
  const row = candidate();
  const input = base({target_candidates: [row], coverage: completeCoverage()});
  const expected = compileLibraryDependencyObservation(input);
  let calls = 0;
  for (const descriptor of [
    {value() { calls++; return {}; }},
    {value: 'synthetic', enumerable: true},
    {get() { calls++; return undefined; }},
  ]) {
    Object.defineProperty(row, 'toJSON', {...descriptor, configurable: true});
    assert.throws(() => compileLibraryDependencyObservation(input),
      {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
    delete row.toJSON;
  }
  assert.equal(calls, 0);
  assert.deepEqual(compileLibraryDependencyObservation(input), expected);
});

test('candidate array rejects numeric-looking keys outside the array length', () => {
  const candidates = [candidate()];
  const input = base({target_candidates: candidates, coverage: completeCoverage()});
  const expected = compileLibraryDependencyObservation(input);
  for (const key of ['4294967295', '9007199254740993']) {
    Object.defineProperty(candidates, key, {value: 'synthetic', enumerable: true, configurable: true});
    assert.equal(candidates.length, 1);
    assert.throws(() => compileLibraryDependencyObservation(input),
      {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
    delete candidates[key];
  }
  assert.deepEqual(compileLibraryDependencyObservation(input), expected);
});

test('source locator rejects a non-enumerable atom ID', () => {
  const input = base();
  const expected = compileLibraryDependencyObservation(input);
  const descriptor = Object.getOwnPropertyDescriptor(input.source_locator, 'atom_id');
  assert.equal(descriptor.enumerable, true);
  Object.defineProperty(input.source_locator, 'atom_id', {...descriptor, enumerable: false});
  assert.throws(() => compileLibraryDependencyObservation(input),
    {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
  Object.defineProperty(input.source_locator, 'atom_id', descriptor);
  assert.deepEqual(compileLibraryDependencyObservation(input), expected);
  delete input.source_locator.atom_id;
  assert.equal(Object.hasOwn(compileLibraryDependencyObservation(input).source_locator, 'atom_id'), false);
});

test('source locator rejects a non-enumerable line', () => {
  const input = base();
  const expected = compileLibraryDependencyObservation(input);
  const descriptor = Object.getOwnPropertyDescriptor(input.source_locator, 'line');
  Object.defineProperty(input.source_locator, 'line', {...descriptor, enumerable: false});
  assert.throws(() => compileLibraryDependencyObservation(input),
    {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
  Object.defineProperty(input.source_locator, 'line', descriptor);
  assert.deepEqual(compileLibraryDependencyObservation(input), expected);
  delete input.source_locator.line;
  assert.equal(Object.hasOwn(compileLibraryDependencyObservation(input).source_locator, 'line'), false);
});

test('source locator rejects a non-enumerable page', () => {
  const input = base();
  input.source_locator.page = 2;
  const expected = compileLibraryDependencyObservation(input);
  assert.equal(expected.source_locator.page, 2);
  Object.defineProperty(input.source_locator, 'page', {enumerable: false});
  assert.throws(() => compileLibraryDependencyObservation(input),
    {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
  Object.defineProperty(input.source_locator, 'page', {enumerable: true});
  assert.deepEqual(compileLibraryDependencyObservation(input), expected);
  delete input.source_locator.page;
  assert.equal(Object.hasOwn(compileLibraryDependencyObservation(input).source_locator, 'page'), false);
});

test('source locator rejects non-enumerable coordinates', () => {
  const input = base();
  const omitted = compileLibraryDependencyObservation(input);
  input.source_locator.coordinates = {x: 2, y: 3};
  const expected = compileLibraryDependencyObservation(input);
  assert.deepEqual(expected.source_locator.coordinates, {x: 2, y: 3});
  Object.defineProperty(input.source_locator, 'coordinates', {enumerable: false});
  assert.throws(() => compileLibraryDependencyObservation(input),
    {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
  Object.defineProperty(input.source_locator, 'coordinates', {enumerable: true});
  assert.deepEqual(compileLibraryDependencyObservation(input), expected);
  delete input.source_locator.coordinates;
  assert.deepEqual(compileLibraryDependencyObservation(input), omitted);
});

test('target namespace rejects a non-enumerable identity scope', () => {
  const input = base();
  const omitted = compileLibraryDependencyObservation(input);
  input.target_namespace.identity_scope = 'target-library';
  const expected = compileLibraryDependencyObservation(input);
  assert.equal(expected.target_namespace.identity_scope, 'target-library');
  Object.defineProperty(input.target_namespace, 'identity_scope', {enumerable: false});
  assert.throws(() => compileLibraryDependencyObservation(input),
    {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
  Object.defineProperty(input.target_namespace, 'identity_scope', {enumerable: true});
  assert.deepEqual(compileLibraryDependencyObservation(input), expected);
  delete input.target_namespace.identity_scope;
  assert.deepEqual(compileLibraryDependencyObservation(input), omitted);
});

test('source snapshot rejects a non-enumerable identity scope', () => {
  const input = base();
  input.source_snapshot.identity_scope = 'single-source-document';
  const expected = compileLibraryDependencyObservation(input);
  assert.equal(expected.source_snapshot.identity_scope, 'single-source-document');
  Object.defineProperty(input.source_snapshot, 'identity_scope', {enumerable: false});
  assert.throws(() => compileLibraryDependencyObservation(input),
    {name: 'Error', message: 'Dependency observation input must be JSON-serializable.'});
  Object.defineProperty(input.source_snapshot, 'identity_scope', {enumerable: true});
  assert.deepEqual(compileLibraryDependencyObservation(input), expected);
  delete input.source_snapshot.identity_scope;
  assert.equal(Object.hasOwn(compileLibraryDependencyObservation(input).source_snapshot, 'identity_scope'), false);
});

test('source locator distinguishes null coordinates from omitted coordinates', () => {
  const input = base();
  const omitted = compileLibraryDependencyObservation(input);
  input.source_locator.coordinates = null;
  const explicitNull = compileLibraryDependencyObservation(input);

  assert.equal(Object.hasOwn(omitted.source_locator, 'coordinates'), false);
  assert.equal(Object.hasOwn(explicitNull.source_locator, 'coordinates'), true);
  assert.equal(explicitNull.source_locator.coordinates, null);
  assert.notEqual(explicitNull.observation_id, omitted.observation_id);
  assert.equal(compileLibraryDependencyObservation(input).observation_id, explicitNull.observation_id);
});

for (const [shape, coordinates] of [['empty object', {}], ['empty array', []]]) {
  test(`source locator preserves ${shape} coordinates separately from omission and null`, () => {
    const sourceLocator = {...locator, coordinates};
    const input = base({source_locator: sourceLocator});
    const before = structuredClone(input);
    const explicitShape = compileLibraryDependencyObservation(input);
    const omittedLocator = {...sourceLocator};
    delete omittedLocator.coordinates;
    const omitted = compileLibraryDependencyObservation(base({source_locator: omittedLocator}));
    const explicitNull = compileLibraryDependencyObservation(base({
      source_locator: {...sourceLocator, coordinates: null},
    }));

    assert.equal(Object.hasOwn(explicitShape.source_locator, 'coordinates'), true);
    assert.deepEqual(explicitShape.source_locator.coordinates, coordinates);
    assert.equal(Object.hasOwn(omitted.source_locator, 'coordinates'), false);
    assert.equal(explicitNull.source_locator.coordinates, null);
    assert.equal(new Set([
      explicitShape.observation_id, omitted.observation_id, explicitNull.observation_id,
    ]).size, 3);
    assert.deepEqual(compileLibraryDependencyObservation(JSON.parse(JSON.stringify(input))), explicitShape);
    assert.deepEqual(compileLibraryDependencyObservation(input), explicitShape);
    assert.deepEqual(input, before);
    for (const result of [explicitShape, omitted, explicitNull]) {
      assert.equal(result.resolution.state, 'unknown');
      assert.equal(result.coverage.absent_authorized, false);
      assert.equal(result.verification.state, 'candidate-unreviewed');
      assert.equal(result.verification.equivalence, 'not-verified');
      assert.equal(result.verification.engineering_verified, false);
    }
    explicitShape.source_locator.coordinates = shape === 'empty array' ? ['mutated'] : {mutated: true};
    assert.deepEqual(sourceLocator.coordinates, coordinates);
  });
}

test('source locator preserves zero line separately from omission', () => {
  const input = base();
  delete input.source_locator.line;
  const omitted = compileLibraryDependencyObservation(input);
  input.source_locator.line = 0;
  const zero = compileLibraryDependencyObservation(input);

  assert.equal(Object.hasOwn(omitted.source_locator, 'line'), false);
  assert.equal(zero.source_locator.line, 0);
  assert.notEqual(zero.observation_id, omitted.observation_id);
});

for (const nullPrototype of [false, true]) {
  test(`source locator preserves null line separately from omission and zero: null prototype=${nullPrototype}`, () => {
    const sourceLocator = Object.assign(Object.create(nullPrototype ? null : Object.prototype), locator);
    sourceLocator.line = null;
    const input = base({source_locator: sourceLocator});
    const before = Object.getOwnPropertyDescriptors(sourceLocator);
    const explicitNull = compileLibraryDependencyObservation(input);
    const omittedLocator = {...sourceLocator};
    delete omittedLocator.line;
    const omitted = compileLibraryDependencyObservation(base({source_locator: omittedLocator}));
    const zero = compileLibraryDependencyObservation(base({source_locator: {...sourceLocator, line: 0}}));

    assert.equal(Object.hasOwn(explicitNull.source_locator, 'line'), true);
    assert.equal(explicitNull.source_locator.line, null);
    assert.equal(Object.hasOwn(omitted.source_locator, 'line'), false);
    assert.equal(zero.source_locator.line, 0);
    assert.equal(new Set([explicitNull.observation_id, omitted.observation_id, zero.observation_id]).size, 3);
    assert.deepEqual(compileLibraryDependencyObservation(JSON.parse(JSON.stringify(input))), explicitNull);
    assert.deepEqual(compileLibraryDependencyObservation(input), explicitNull);
    assert.deepEqual(Object.getOwnPropertyDescriptors(sourceLocator), before);
    assert.equal(explicitNull.resolution.state, 'unknown');
    assert.equal(explicitNull.coverage.absent_authorized, false);
    assert.equal(explicitNull.verification.state, 'candidate-unreviewed');
    assert.equal(explicitNull.verification.equivalence, 'not-verified');
    assert.equal(explicitNull.verification.engineering_verified, false);
  });
}

for (const nullPrototype of [false, true]) {
  test(`source locator preserves zero page separately from omission: null prototype=${nullPrototype}`, () => {
    const prototype = nullPrototype ? null : Object.prototype;
    const sourceLocator = Object.assign(Object.create(prototype), locator, {page: 0});
    const input = base({source_locator: sourceLocator});
    const before = Object.getOwnPropertyDescriptors(sourceLocator);
    const zero = compileLibraryDependencyObservation(input);
    const omittedLocator = Object.assign(Object.create(prototype), sourceLocator);
    delete omittedLocator.page;
    const omittedInput = base({source_locator: omittedLocator});
    const omitted = compileLibraryDependencyObservation(omittedInput);

    assert.equal(Object.hasOwn(zero.source_locator, 'page'), true);
    assert.equal(zero.source_locator.page, 0);
    assert.equal(Object.hasOwn(omitted.source_locator, 'page'), false);
    assert.notEqual(zero.observation_id, omitted.observation_id);
    assert.deepEqual(compileLibraryDependencyObservation(JSON.parse(JSON.stringify(input))), zero);
    assert.deepEqual(compileLibraryDependencyObservation(JSON.parse(JSON.stringify(omittedInput))), omitted);
    assert.deepEqual(compileLibraryDependencyObservation(input), zero);
    assert.deepEqual(Object.getOwnPropertyDescriptors(sourceLocator), before);
    assert.equal(Object.getPrototypeOf(sourceLocator), prototype);
    assert.equal(Object.hasOwn(omittedLocator, 'page'), false);
    for (const result of [zero, omitted]) {
      assert.equal(result.resolution.state, 'unknown');
      assert.equal(result.coverage.absent_authorized, false);
      assert.equal(result.verification.state, 'candidate-unreviewed');
      assert.equal(result.verification.equivalence, 'not-verified');
      assert.equal(result.verification.engineering_verified, false);
    }
    sourceLocator.page = 7;
    assert.equal(zero.source_locator.page, 0);
    zero.source_locator.page = 9;
    assert.equal(sourceLocator.page, 7);
  });
}

for (const nullPrototype of [false, true]) {
  test(`source locator preserves null page separately from omission and zero: null prototype=${nullPrototype}`, () => {
    const prototype = nullPrototype ? null : Object.prototype;
    const sourceLocator = Object.assign(Object.create(prototype), locator, {page: null});
    const input = base({source_locator: sourceLocator});
    const before = Object.getOwnPropertyDescriptors(sourceLocator);
    const explicitNull = compileLibraryDependencyObservation(input);
    const omittedLocator = Object.assign(Object.create(prototype), sourceLocator);
    delete omittedLocator.page;
    const omitted = compileLibraryDependencyObservation(base({source_locator: omittedLocator}));
    const zero = compileLibraryDependencyObservation(base({source_locator: {...sourceLocator, page: 0}}));

    assert.equal(Object.hasOwn(explicitNull.source_locator, 'page'), true);
    assert.equal(explicitNull.source_locator.page, null);
    assert.equal(Object.hasOwn(omitted.source_locator, 'page'), false);
    assert.equal(zero.source_locator.page, 0);
    assert.equal(new Set([explicitNull.observation_id, omitted.observation_id, zero.observation_id]).size, 3);
    assert.deepEqual(compileLibraryDependencyObservation(JSON.parse(JSON.stringify(input))), explicitNull);
    assert.deepEqual(
      compileLibraryDependencyObservation(base({source_locator: JSON.parse(JSON.stringify(omittedLocator))})),
      omitted,
    );
    assert.deepEqual(compileLibraryDependencyObservation(input), explicitNull);
    assert.deepEqual(Object.getOwnPropertyDescriptors(sourceLocator), before);
    assert.equal(Object.getPrototypeOf(sourceLocator), prototype);
    assert.equal(Object.hasOwn(omittedLocator, 'page'), false);
    for (const result of [explicitNull, omitted, zero]) {
      assert.equal(result.resolution.state, 'unknown');
      assert.equal(result.coverage.absent_authorized, false);
      assert.equal(result.verification.state, 'candidate-unreviewed');
      assert.equal(result.verification.equivalence, 'not-verified');
      assert.equal(result.verification.engineering_verified, false);
    }
    sourceLocator.page = 7;
    assert.equal(explicitNull.source_locator.page, null);
    explicitNull.source_locator.page = 9;
    assert.equal(sourceLocator.page, 7);
  });
}

for (const nullPrototype of [false, true]) {
  test(`source locator preserves null atom ID separately from omission and value: null prototype=${nullPrototype}`, () => {
    const prototype = nullPrototype ? null : Object.prototype;
    const sourceLocator = Object.assign(Object.create(prototype), locator, {atom_id: null});
    const input = base({source_locator: sourceLocator});
    const before = Object.getOwnPropertyDescriptors(sourceLocator);
    const explicitNull = compileLibraryDependencyObservation(input);
    const omittedLocator = Object.assign(Object.create(prototype), sourceLocator);
    delete omittedLocator.atom_id;
    const omitted = compileLibraryDependencyObservation(base({source_locator: omittedLocator}));
    const value = compileLibraryDependencyObservation(base({
      source_locator: Object.assign(Object.create(prototype), sourceLocator, {atom_id: 'meta-2'}),
    }));

    assert.equal(Object.hasOwn(explicitNull.source_locator, 'atom_id'), true);
    assert.equal(explicitNull.source_locator.atom_id, null);
    assert.equal(Object.hasOwn(omitted.source_locator, 'atom_id'), false);
    assert.equal(value.source_locator.atom_id, 'meta-2');
    assert.equal(new Set([explicitNull.observation_id, omitted.observation_id, value.observation_id]).size, 3);
    assert.deepEqual(compileLibraryDependencyObservation(JSON.parse(JSON.stringify(input))), explicitNull);
    assert.deepEqual(compileLibraryDependencyObservation(input), explicitNull);
    assert.deepEqual(Object.getOwnPropertyDescriptors(sourceLocator), before);
    assert.equal(Object.getPrototypeOf(sourceLocator), prototype);
    assert.equal(Object.hasOwn(omittedLocator, 'atom_id'), false);
    for (const result of [explicitNull, omitted, value]) {
      assert.equal(result.resolution.state, 'unknown');
      assert.equal(result.coverage.absent_authorized, false);
      assert.equal(result.verification.state, 'candidate-unreviewed');
      assert.equal(result.verification.equivalence, 'not-verified');
      assert.equal(result.verification.engineering_verified, false);
    }
    sourceLocator.atom_id = 'meta-3';
    assert.equal(explicitNull.source_locator.atom_id, null);
    explicitNull.source_locator.atom_id = 'meta-4';
    assert.equal(sourceLocator.atom_id, 'meta-3');
  });
}

for (const referenceMode of ['target_id', 'source_id_mapping']) {
  test(`missing target namespace normalizes absence without granting resolution: ${referenceMode}`, () => {
    const rawReference = referenceMode === 'target_id' ? 'sym-1' : 'sym-source-1';
    const scenarios = [
      {complete: true, matched: true, expected: 'resolved'},
      {complete: true, matched: false, expected: referenceMode === 'target_id' ? 'absent' : 'unknown'},
      {complete: false, matched: true, expected: 'unknown'},
      {complete: false, matched: false, expected: 'unknown'},
    ];
    for (const {complete, matched, expected} of scenarios) {
      const input = base({
        raw_reference: rawReference, reference_mode: referenceMode,
        coverage: completeCoverage({enumeration_status: complete ? 'complete' : 'partial', complete}),
        target_candidates: matched ? [candidate()] : [],
      });
      const before = structuredClone(input);
      const explicit = compileLibraryDependencyObservation(input);
      assert.equal(explicit.resolution.state, expected);
      assert.deepEqual(explicit.target_namespace, targetNamespace);
      assert.deepEqual(explicit.resolution.target, expected === 'resolved' ? input.target_candidates[0] : null);
      assert.equal(explicit.coverage.absent_authorized, expected === 'absent');
      const results = [explicit];
      for (const representation of ['omitted', 'null', 'undefined']) {
        const missingInput = structuredClone(input);
        if (representation === 'omitted') delete missingInput.target_namespace;
        else missingInput.target_namespace = representation === 'null' ? null : undefined;
        const missingBefore = structuredClone(missingInput);
        const result = compileLibraryDependencyObservation(missingInput);
        assert.equal(result.target_namespace, null, representation);
        assert.equal(result.resolution.state, 'unknown', representation);
        assert.equal(result.resolution.target, null, representation);
        assert.equal(result.coverage.absent_authorized, false, representation);
        assert.notEqual(result.observation_id, explicit.observation_id, representation);
        assert.deepEqual(compileLibraryDependencyObservation(missingInput), result, representation);
        assert.deepEqual(compileLibraryDependencyObservation(JSON.parse(JSON.stringify(missingInput))), result, representation);
        assert.deepEqual(missingInput, missingBefore, representation);
        results.push(result);
      }
      assert.equal(new Set(results.slice(1).map(result => result.observation_id)).size, 1);
      for (const result of results) {
        assert.equal(result.observation_state, 'observed');
        assert.equal(result.raw_reference, rawReference);
        assert.equal(result.resolution.reference_mode, referenceMode);
        assert.deepEqual(result.resolution.candidates, input.target_candidates);
        assert.deepEqual(result.resolution.evidence, matched ? [{evidence_id: 'evidence-1'}] : []);
        assert.equal(result.verification.state, 'candidate-unreviewed');
        assert.equal(result.verification.equivalence, 'not-verified');
        assert.equal(result.verification.engineering_verified, false);
        assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
      }
      assert.deepEqual(compileLibraryDependencyObservation(JSON.parse(JSON.stringify(input))), explicit);
      assert.deepEqual(compileLibraryDependencyObservation(input), explicit);
      assert.deepEqual(input, before);
    }
  });
}
