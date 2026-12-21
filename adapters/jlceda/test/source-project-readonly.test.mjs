import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { auditFrozenCbbBlocks, observeProject, observeProjectReadOnly } from '../build/source-project.js';
import { sourceBindings,sourceBoardIds } from '../build/source-context.js';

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
  edit(manifest.profile, files, manifest);
  files.set(manifestPath, Buffer.from(JSON.stringify(manifest)));
  return files;
}

const observe = edit => observeProjectReadOnly(manifestPath, fixture(edit));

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

const schConfigPath = 'sch/Main/Main.ecfg';
const cbbSource = (uuid, {title = 'Main', version = '10', updateTime = 10, docType = 17} = {}) =>
  row('DOCHEAD', {docType: 'SYMBOL', uuid, client: 'c', version, updateTime}) + meta({title, docType, source: ''});
function cbbFixture(edit = () => {}) {
  return fixture((profile, files, manifest) => {
    manifest.cbb_project = true;
    profile.blockSymbols = {sym: {uuid: 'sym', title: 'Main', docType: 17, source: '', version: '10', updateTime: 10}};
    files.set(schConfigPath, Buffer.concat([Buffer.from(cbbSource('sym')), files.get(schConfigPath)]));
    edit(profile, files, manifest);
  });
}

test('scoped CBB observation binds the excluded symbol to its shared config bytes', () => {
  const files = cbbFixture((p, f) => { delete p.pcbs.f; f.delete(freePcbPath); });
  const report = observeProjectReadOnly(manifestPath, files);
  assert.equal(report.revision_witness.manifest.sha256, hash(files.get(manifestPath)));
  assert.deepEqual(report.bindings.map(b => b.uuid).sort(), ['c', 'p', 's']);
  assert.deepEqual(report.excluded_design_files.find(b => b.uuid === 'sym'), {
    path: schConfigPath, doc_type: 'SYMBOL', uuid: 'sym', board: null, parent: null,
    reason: 'cbb-block-symbol-not-analyzed', manifest_title: 'Main', manifest_doc_type: 17,
    head_line: 1, meta_line: 2, bytes: files.get(schConfigPath).length, sha256: hash(files.get(schConfigPath)),
  });
  assert.equal(report.inventory.filter(entry => entry.path === schConfigPath).length, 1);
  assert.equal(report.summary.electrical_verification, 'not-run');
  assert.throws(() => observeProject(manifestPath, files), /Unsupported profile section blockSymbols/);
});

test('scoped CBB observation rejects ambiguous and malformed symbol bindings', () => {
  const cases = [
    [(_p, _f, m) => { m.cbb_project = 1; }, /Unsupported profile section blockSymbols/],
    [p => { p.blockSymbols = []; }, /Unsupported profile section blockSymbols/],
    [p => { p.blockSymbols.sym.uuid = 'other'; }, /Profile key\/UUID mismatch/],
    [p => { p.blockSymbols.sym.docType = 16; }, /Unsupported CBB block symbol profile/],
    [p => { p.blockSymbols.sym.source = 'external'; }, /Unsupported CBB block symbol profile/],
    [p => { p.blockSymbols.s = {...p.blockSymbols.sym, uuid: 's'}; }, /Duplicate primary project UUID/],
    [(_p, f) => f.set(schConfigPath, source('SCH', 's', {board: 'b'})), /requires one exact embedded SCH config document/],
    [(_p, f) => f.set('pcb/Board.epcb2', Buffer.concat([Buffer.from(cbbSource('sym')), f.get('pcb/Board.epcb2')])), /requires one exact embedded SCH config document/],
    [p => { p.blockSymbols.sym.title = 'Other'; }, /META mismatch/],
    [p => { p.blockSymbols.sym.version = '11'; }, /revision field mismatch: version/],
    [(_p, f) => f.set('sch/Main/Extra.ecfg', Buffer.from(cbbSource('extra'))), /Unmapped project design file/],
  ];
  for (const [edit, pattern] of cases) assert.throws(() => observeProjectReadOnly(manifestPath, cbbFixture(edit)), pattern);
});

test('frozen CBB checkpoint requires both original inventory and matching embedded identity', () => {
  const frozen=cbbFixture();
  const digestOf=files=>hash(JSON.stringify([...files].sort(([a],[b])=>a<b?-1:a>b?1:0)
    .map(([path,bytes])=>({path,bytes:bytes.length,sha256:hash(bytes)}))));
  const digest=digestOf(frozen);
  const audit=auditFrozenCbbBlocks(manifestPath,frozen,digest);
  assert.equal(audit.status,'observed-excluded');
  assert.equal(audit.documents.length,1);
  assert.equal(audit.documents[0].path,schConfigPath);
  assert.equal(audit.documents[0].sha256,hash(frozen.get(schConfigPath)));
  const replaced=new Map(frozen);
  replaced.set(schConfigPath,Buffer.from(frozen.get(schConfigPath).toString().replace('"title":"Main"','"title":"Else"')));
  assert.equal(replaced.get(schConfigPath).length,frozen.get(schConfigPath).length);
  assert.equal(auditFrozenCbbBlocks(manifestPath,replaced,digest).code,'frozen-inventory-mismatch');
  assert.equal(auditFrozenCbbBlocks(manifestPath,replaced,digestOf(replaced)).code,'block-symbol-identity-unverified');
  const missing=new Map(frozen);
  missing.delete(schConfigPath);
  assert.equal(auditFrozenCbbBlocks(manifestPath,missing,digest).code,'frozen-inventory-mismatch');
  assert.equal(auditFrozenCbbBlocks(manifestPath,missing,digestOf(missing)).code,'block-symbol-identity-unverified');
  const ordinary=fixture();
  assert.deepEqual(auditFrozenCbbBlocks(manifestPath,ordinary,digestOf(ordinary)),{status:'not-applicable'});
});
