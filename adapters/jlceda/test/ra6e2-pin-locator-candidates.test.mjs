import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {deriveRa6e2PinLocators, observeRa6e2PinLocatorCandidates} from '../build/ra6e2-pin-locator-candidates.js';
import {observeProjectReadOnly} from '../build/source-project.js';

const board = '0d6fdceced7bb345';
const schematic = 'test-schematic';
const page = 'e6a2528e624140759706b28dea1a71e6';
const pcb = 'ea7c232c881335e0';
const pagePath = 'sch/Schematic1/P1.esch2';
const pcbPath = 'pcb/PCB2.epcb2';
const row = (header, data) => `${JSON.stringify(header)}||${JSON.stringify(data)}|\n`;
const document = (docType, uuid, extra = '') => Buffer.from(row({type: 'DOCHEAD'}, {docType, uuid, client: 'fixture'}) + extra);

// Synthetic bytes deliberately mimic the declared PCB/page identity, while
// omitting all real design content and therefore differing from the frozen inventory.
function lookalike() {
  return new Map([
    ['RA6E2.eprj3', Buffer.from(JSON.stringify({format: 'folder', profile: {
      boards: {[board]: {uuid: board}},
      schematics: {[schematic]: {uuid: schematic, name: 'Schematic1', board}},
      sheets: {[page]: {uuid: page, title: 'P1', schematic_uuid: schematic}},
      pcbs: {[pcb]: {uuid: pcb, title: 'PCB2', board, parent_uuid: ''}},
      panels: {},
    }}))],
    ['sch/Schematic1/Schematic1.ecfg', document('SCH', schematic, row({type: 'META', id: 'META', ticket: 1}, {board}))],
    [pagePath, document('SCH_PAGE', page)],
    [pcbPath, document('PCB', pcb)],
  ]);
}

test('rejects a parseable substitute with the expected board and document UUIDs', () => {
  const files = lookalike();
  const project = observeProjectReadOnly('RA6E2.eprj3', files);
  assert.equal(project.bindings.find(b => b.path === pagePath)?.uuid, page);
  assert.equal(project.bindings.find(b => b.path === pcbPath)?.uuid, pcb);
  assert.throws(() => deriveRa6e2PinLocators(project), /require the frozen RA6E2 source inventory/);
  assert.throws(() => deriveRa6e2PinLocators({...project, manifest_path:'other.eprj3'}), /Expected RA6E2 source manifest/);
  assert.throws(() => observeRa6e2PinLocatorCandidates(files), /require the frozen RA6E2 source inventory/);
});

test('rejects missing project siblings instead of emitting partial locator candidates', () => {
  const files = lookalike();
  files.delete(pcbPath);
  assert.throws(() => observeRa6e2PinLocatorCandidates(files), /Missing mapped source: pcb\/PCB2\.epcb2/);
});

test('CLI rejects missing or extra arguments without writing a receipt to stdout', () => {
  const cli = fileURLToPath(new URL('../build/ra6e2-pin-locator-candidates-cli.js', import.meta.url));
  for (const args of [[], ['unused-directory', 'unexpected-argument'], ['unused-directory', '--pin-cases', 'extra']]) {
    const result = spawnSync(process.execPath, [cli, ...args], {encoding: 'utf8', windowsHide: true});
    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /Usage: ra6e2-pin-locator-candidates-cli/);
  }
});
