import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { archiveManifestInventory, observeProject, observeProjectReadOnly } from '../build/source-project.js';
import { sourceBindings,sourceBoardIds } from '../build/source-context.js';
import { auditSimulationScope } from '../build/simulation-scope.js';

const manifestPath = 'design.eprj3';
const simulatorPath = 'sch/Simulation/Simulation.ecfg';
const simulationPath = 'sch/Simulation/Transient.esch2';
const freePcbPath = 'pcb/Standalone.epcb2';
const row = (type, data, fields = {}) => JSON.stringify({type, ...fields}) + '||' + JSON.stringify(data) + '|\n';
const head = (docType, uuid) => row('DOCHEAD', {docType, uuid, client: 'c'});
const meta = data => row('META', data, {id: 'META', ticket: 1});
const source = (docType, uuid, data, prefix = '') => Buffer.from(prefix + head(docType, uuid) + (data ? meta(data) : ''));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function fixture(edit = () => {}) {
  const manifest = {format: 'folder', profile: {
    boards: {b: {uuid: 'b'}}, schematics: {s: {uuid: 's', name: 'Main', board: 'b'}},
    sheets: {p: {uuid: 'p', title: 'Page', schematic_uuid: 's'}}, panels: {}, blockSymbols: {},
    pcbs: {c: {uuid: 'c', title: 'Board', board: 'b', parent_uuid: ''}, f: {uuid: 'f', title: 'Standalone', board: '', parent_uuid: ''}},
    simSchematics: {g: {uuid: 'g', title: 'Simulation'}},
    simulations: {t: {uuid: 't', title: 'Transient', simSchematic: 'g', docType: 8}},
  }};
  const simPrefix = head('SYMBOL', 'lib') + row('PART', {title: 'D'}, {id: 'part', ticket: null});
  const files = new Map([
    ['sch/Main/Main.ecfg', source('SCH', 's', {board: 'b'})],
    ['sch/Main/Page.esch2', source('SCH_PAGE', 'p', {title: 'Page', schematic: 's'})],
    ['pcb/Board.epcb2', source('PCB', 'c', {title: 'Board', board: 'b', parent: ''})],
    [freePcbPath, source('PCB', 'f', {title: 'Standalone', board: '', parent: ''})],
    [simulatorPath, source('SIMULATION_SCH', 'g', {title: 'Simulation'})],
    [simulationPath, source('SIMULATION', 't', {title: 'Transient', simSchematic: 'g', docType: 8}, simPrefix)],
    ['notes.md', Buffer.from('Ancillary file')],
  ]);
  edit(manifest.profile, files);
  files.set(manifestPath, Buffer.from(JSON.stringify(manifest)));
  return files;
}

const observe = edit => observeProjectReadOnly(manifestPath, fixture(edit));

const append = (files, path, rows) => files.set(path, Buffer.concat([files.get(path), Buffer.from(rows)]));
const component = id => row('COMPONENT', {}, {id, ticket: 2});
const attr = (id, parentId, key, value) => row('ATTR', {parentId, key, value}, {id, ticket: 3});

test('simulation audit retains source lines and separates same-designator hits from identity', () => {
  const files = fixture((_profile, f) => {
    append(f, 'sch/Main/Page.esch2', component('u') + attr('ref', 'u', 'Designator', 'U1') +
      attr('dev', 'u', 'Device', 'physical'));
    append(f, simulationPath, '\n' + component('u') + attr('ref', 'u', 'Designator', 'U1') +
      attr('dev', 'u', 'Device', 'model') + attr('uid', 'u', 'Unique ID', '') +
      row('WIRE', {}, {id: 'w', ticket: 4}) + head('DEVICE', 'tail') + component('library-only'));
  });
  const {summary, documents, page_matches} = auditSimulationScope(manifestPath, files);
  assert.equal(summary.simulation_files, 2);
  assert.equal(summary.components, 1);
  assert.equal(summary.electrical_coverage, 'unknown');
  assert.deepEqual(documents.map(d => d.path).sort(), [simulatorPath, simulationPath]);
  const page = documents.find(d => d.path === simulationPath);
  assert.equal(page.parent, 'g');
  assert.equal(page.sha256, hash(files.get(simulationPath)));
  assert.deepEqual(page.unparsed_rows, [1, 2, 11, 12]); // Includes PART with null ticket in embedded library.
  assert.deepEqual(page.wire_lines, [10]);
  const [u] = page.components;
  assert.equal(u.line, 6);
  assert.equal(u.id, 'u');
  assert.deepEqual(u.designator, {state: 'observed', values: [{line: 7, value: 'U1'}]});
  assert.deepEqual(u.device, {state: 'observed', values: [{line: 8, value: 'model'}]});
  assert.deepEqual(u.unique_id, {state: 'blank', values: [{line: 9, value: ''}]});
  assert.equal(u.same_designator.length, 1);
  assert.equal(page_matches[0].index, u.same_designator[0]);
  assert.equal(page_matches[0].device.values[0].value, 'physical');
  assert.equal(page_matches[0].page_uuid, 'p');
  assert.equal(u.identity, 'unverified');
});

test('simulation audit preserves unhandled rows, absent values and null values separately', () => {
  const files = fixture((_profile, f) => append(f, simulationPath, component('x') +
    attr('a', 'x', 'Device', undefined) + attr('b', 'x', 'Unique ID', null) +
    attr('c', 'orphan', 'Designator', 'C1') + row('NG_SETTING', {}, {id:'ng',ticket:4})));
  const page = auditSimulationScope(manifestPath, files).documents.find(d => d.uuid === 't');
  const [x] = JSON.parse(JSON.stringify(page.components));
  assert.deepEqual(x.device, {state:'invalid', values:[{line:6}]});
  assert.deepEqual(x.unique_id, {state:'invalid', values:[{line:7,value:null}]});
  assert.deepEqual(page.unparsed_atoms, [8,9]);
});

test('simulation audit does not choose between duplicate claims or invent missing identifiers', () => {
  const files = fixture((_profile, f) => append(f, simulationPath, component('x') +
    attr('a', 'x', 'Device', 'first') + attr('b', 'x', 'Device', 'second') + attr('c', 'x', 'Unique ID', 0)));
  const page = auditSimulationScope(manifestPath, files).documents.find(d => d.uuid === 't');
  const [x] = page.components;
  assert.deepEqual(x.designator, {state: 'missing', values: []});
  assert.deepEqual(x.device, {state: 'ambiguous', values: [{line: 6, value: 'first'}, {line: 7, value: 'second'}]});
  assert.equal(x.unique_id.state, 'invalid');
  assert.deepEqual(x.same_designator, []);
  assert.equal(x.identity, 'unverified');
});

test('the simulation body still requires valid tickets and unique atom IDs', () => {
  for (const rows of [row('COMPONENT', {}, {id: 'x', ticket: null}), component('x') + component('x')]) {
    const files = fixture((_profile, f) => append(f, simulationPath, rows));
    assert.doesNotThrow(() => observeProjectReadOnly(manifestPath, files));
    assert.throws(() => auditSimulationScope(manifestPath, files));
  }
});

test('scoped observation inventories whole project and binds only supported design documents', () => {
  const files = fixture();
  const report = observeProjectReadOnly(manifestPath, files);
  assert.equal(report.summary.state, 'observed-scoped-folder');
  assert.equal(report.summary.files, files.size);
  assert.equal(report.summary.bound_documents, 3);
  assert.equal(report.summary.host_verification, 'not-run');
  assert.equal(report.summary.electrical_verification, 'not-run');
  assert.equal(report.summary.connectivity, 'not-inferred');
  assert.deepEqual(report.bindings.map(b => b.uuid).sort(), ['c', 'p', 's']);
  assert.deepEqual(report.auxiliary_files, ['notes.md']);
  assert.equal(report.inventory.length, files.size);
  assert.equal(report.excluded_design_files.length, 3);
  for (const [path, uuid, doc_type, parent, reason] of [
    [freePcbPath, 'f', 'PCB', null, 'unassigned-pcb-not-analyzed'],
    [simulatorPath, 'g', 'SIMULATION_SCH', null, 'simulation-not-analyzed'],
    [simulationPath, 't', 'SIMULATION', 'g', 'simulation-not-analyzed'],
  ]) {
    const bytes = files.get(path);
    const excluded = report.excluded_design_files.find(entry => entry.path === path);
    assert.ok(excluded, path);
    assert.deepEqual({uuid: excluded.uuid, doc_type: excluded.doc_type, board: excluded.board,
      parent: excluded.parent, reason: excluded.reason, sha256: excluded.sha256, bytes: excluded.bytes},
    {uuid, doc_type, board: null, parent, reason, sha256: hash(bytes), bytes: bytes.length});
    assert.ok(report.inventory.some(entry => entry.path === path && entry.sha256 === hash(bytes)), path);
  }
  assert.throws(() => observeProject(manifestPath, files), /Unknown board reference/);

  const strictFiles = fixture((profile, files) => {
    delete profile.pcbs.f;
    files.delete(freePcbPath);
  });
  const strict = observeProject(manifestPath, strictFiles);
  assert.equal(strict.summary.state, 'observed-supported-folder');
  assert.equal(strict.summary.bound_documents, 3);
  assert.equal(strict.excluded_design_files.length, 2);
  assert.deepEqual(strict.excluded_design_files.map(entry => entry.doc_type).sort(), ['SIMULATION', 'SIMULATION_SCH']);
  assert.throws(() => sourceBindings(report), /Strict folder project observation required/);
  assert.throws(() => sourceBoardIds(report), /Strict folder project observation required/);
});

test('archive manifest inventory declares expected paths without requiring source bodies', () => {
  const files = fixture();
  const bytes = files.get(manifestPath);
  const {bindings, excluded_design_files} = observeProjectReadOnly(manifestPath, files);
  assert.deepEqual(archiveManifestInventory(manifestPath, bytes), {
    schema_version: 1,
    manifest_sha256: hash(bytes),
    documents: bindings.map(({path, doc_type, uuid}) => ({path, doc_type, uuid})),
    excluded: excluded_design_files.map(({path, doc_type, uuid, reason}) => ({path, doc_type, uuid, reason})),
  });
  const ambiguous = fixture(p => { p.sheets.duplicate = {...p.sheets.p, uuid: 'duplicate', title: 'page'}; });
  assert.throws(() => archiveManifestInventory(manifestPath, ambiguous.get(manifestPath)), /Duplicate mapped project path/);
});

test('scoped observation with no exclusions remains a scoped report', () => {
  const report = observe((p, f) => {
    p.pcbs = {c: p.pcbs.c};
    p.simulations = {};
    p.simSchematics = {};
    for (const path of [freePcbPath, simulatorPath, simulationPath]) f.delete(path);
  });
  assert.equal(report.summary.state, 'observed-scoped-folder');
  assert.deepEqual(report.bindings.map(b => b.uuid).sort(), ['c', 'p', 's']);
});

test('scoped observation rejects incorrect excluded-document identities or metadata', () => {
  const cases = {
    'different simulation UUID in DOCHEAD': (_p, f) => f.set(simulationPath, source('SIMULATION', 'other', {title: 'Transient', simSchematic: 'g', docType: 8})),
    'unknown manifest simulation parent': p => { p.simulations.t.simSchematic = 'missing'; },
    'wrong source simulation parent': (_p, f) => f.set(simulationPath, source('SIMULATION', 't', {title: 'Transient', simSchematic: 'other', docType: 8})),
    'wrong source simulation type number': (_p, f) => f.set(simulationPath, source('SIMULATION', 't', {title: 'Transient', simSchematic: 'g', docType: 9})),
    'wrong simulation group title': (_p, f) => f.set(simulatorPath, source('SIMULATION_SCH', 'g', {title: 'other'})),
    'wrong source PCB title': (_p, f) => f.set(freePcbPath, source('PCB', 'f', {title: 'Other', board: '', parent: ''})),
    'wrong source PCB parent': (_p, f) => f.set(freePcbPath, source('PCB', 'f', {title: 'Standalone', board: '', parent: 'b'})),
    'wrong source PCB board': (_p, f) => f.set(freePcbPath, source('PCB', 'f', {title: 'Standalone', board: 'b', parent: ''})),
    'unknown nonempty PCB board': p => { p.pcbs.f.board = 'missing'; },
    'explicit null PCB board': p => { p.pcbs.f.board = null; },
  };
  for (const [label, edit] of Object.entries(cases)) assert.throws(() => observe(edit), undefined, label);
});

test('scoped observation rejects incomplete coverage and a second primary DOCHEAD in an excluded file', () => {
  const cases = {
    'missing excluded file': (_p, f) => f.delete(simulationPath),
    'unlisted design source': (_p, f) => f.set('sch/Simulation/Unlisted.esch2', source('SIMULATION', 'extra', {simSchematic: 'g', docType: 8})),
    'only non-matching file path case': (_p, f) => { f.set('sch/Simulation/transient.esch2', f.get(simulationPath)); f.delete(simulationPath); },
    'duplicate expected primary': (_p, f) => f.set(simulationPath, Buffer.concat([Buffer.from(head('SIMULATION', 't')), f.get(simulationPath)])),
    'extra SCH_PAGE with another UUID before expected simulation': (_p, f) => f.set(simulationPath, Buffer.concat([Buffer.from(head('SCH_PAGE', 'extra')), f.get(simulationPath)])),
  };
  for (const [label, edit] of Object.entries(cases)) assert.throws(() => observe(edit), undefined, label);
});
