import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { resolveNativeCandidateFields } from '../build/native-candidate-locator.js';

const manifestPath = 'design.eprj3';
const schPath = 'sch/Main/Page.esch2';
const pcbPath = 'pcb/Board.epcb2';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const inventorySha = files => sha(Buffer.from(JSON.stringify([...files.keys()].sort().map(path => {
  const data = files.get(path);
  return { path, bytes: data.length, sha256: sha(data) };
}))));
const row = (type, id, data) => JSON.stringify({ type, ...(id ? { id, ticket: 1 } : {}) })
  + '||' + (data === undefined ? '' : JSON.stringify(data)) + '|\n';
const head = (docType, uuid) => row('DOCHEAD', null, { docType, uuid, client: 'c' });

function fixture() {
  const manifest = { format: 'folder', profile: { boards: { b: { uuid: 'b' } },
    schematics: { s: { uuid: 's', name: 'Main', board: 'b' } },
    sheets: { p: { uuid: 'p', title: 'Page', schematic_uuid: 's' } },
    pcbs: { c: { uuid: 'c', title: 'Board', board: 'b', parent_uuid: '' } },
    panels: {}, blockSymbols: {}, simSchematics: {}, simulations: {} } };
  const padId = JSON.stringify(['PAD_NET', 'e1', '1', 'pad-a']);
  // Give both files the same atom ID to exercise document scoping, not just line matching.
  const files = new Map([
    [pcbPath, Buffer.from(head('PCB', 'c') + row('COMPONENT', 'e1', { x: 5 })
      + row('PAD_NET', padId, { padNet: '+3V3' }))],
    ['notes.md', Buffer.from('evidence')],
    [schPath, Buffer.from(head('SCH_PAGE', 'p')
      + row('COMPONENT', 'e1', { attrs: { 'a/b~c': [false, null, 0] } })
      + row('ATTR', 'e2', { parentId: 'e1', key: 'Designator', value: 'R1' })
      + row('ATTR', 'removed', undefined) + head('SYMBOL', 'embedded-sym')
      + row('ATTR', 'e1', { parentId: 'pin-a', key: 'Pin Number', value: '1' }))],
    ['sch/Main/Main.ecfg', Buffer.from(head('SCH', 's') + row('META', 'META', { board: 'b' }))],
    [manifestPath, Buffer.from(JSON.stringify(manifest))],
  ]);
  const sch = { path: schPath, sha256: sha(files.get(schPath)), document_uuid: 'p',
    document_type: 'SCH_PAGE', line: 2, atom_id: 'e1', field: '/attrs/a~1b~0c/0' };
  const pcb = { path: pcbPath, sha256: sha(files.get(pcbPath)), document_uuid: 'c',
    document_type: 'PCB', line: 3, atom_id: padId, field: '/padNet' };
  return { files, digest: inventorySha(files), sch, pcb };
}

const resolve = (files, digest, selectors) => resolveNativeCandidateFields(manifestPath, files, digest, selectors);

test('resolves exact native payload fields in request order, retaining falsy values', () => {
  const { files, digest, sch, pcb } = fixture();
  const pin = { ...sch, document_uuid: 'embedded-sym', document_type: 'SYMBOL', line: 6, field: '/value' };
  const selectors = [pcb, sch, { ...sch, field: '/attrs/a~1b~0c/1' }, { ...sch, field: '/attrs/a~1b~0c/2' }, pin];
  const result = resolve(files, digest, selectors);
  assert.equal(result.state, 'observed-candidate');
  assert.equal(result.source_revision_verified, false);
  assert.equal(result.engineering_verified, false);
  assert.equal(result.migration_authorized, false);
  assert.deepEqual(result.fields.map(({ selector, value }) => ({ selector, value })),
    selectors.map((selector, i) => ({ selector, value: ['+3V3', false, null, 0, '1'][i] })));
});

test('rejects a changed or omitted sibling even when the selected file is unchanged', () => {
  const { files, digest, sch } = fixture();
  files.set('notes.md', Buffer.from('changed!')); // Same length; only digest changes.
  assert.throws(() => resolve(files, digest, [sch]), /inventory digest mismatch/i);
  files.delete('notes.md');
  assert.throws(() => resolve(files, digest, [sch]), /inventory digest mismatch/i);
});

test('rejects a changed selected file even when using the new inventory digest with the old locator', () => {
  const { files, digest, sch } = fixture();
  files.set(schPath, Buffer.from(files.get(schPath).toString().replace('false', 'true')));
  assert.throws(() => resolve(files, digest, [sch]), /inventory digest mismatch/i);
  assert.throws(() => resolve(files, inventorySha(files), [sch]), /artifact path or digest mismatch/i);
});

test('rejects mismatched document, row, or atom identity within the same frozen bytes', () => {
  const { files, digest, sch, pcb } = fixture();
  for (const patch of [ { document_uuid: 'c' }, { document_type: 'PCB' },
    { line: 3 }, { atom_id: 'e2' }, { path: pcbPath, sha256: pcb.sha256 },
    { line: 4, atom_id: 'removed' } ]) {
    assert.throws(() => resolve(files, digest, [sch, { ...sch, ...patch }]), JSON.stringify(patch));
  }
});

test('rejects malformed, absent, and noncanonical payload paths instead of resolving a fallback', () => {
  const { files, digest, sch } = fixture();
  for (const field of ['attrs', '/attrs/a~2b', '/attrs/a~1b~0c/01', '/attrs/a~1b~0c/3',
    '/attrs/a~1b~0c/0/nope', '/attrs/missing', '/attrs/__proto__', '/ticket']) {
    assert.throws(() => resolve(files, digest, [{ ...sch, field }]), /native payload field/i, field);
  }
});

test('rejects duplicate selectors and ambiguous source rows', () => {
  const { files, digest, sch } = fixture();
  assert.throws(() => resolve(files, digest, [sch, { ...sch }]), /duplicate native candidate field/i);
  const ambiguous = Buffer.from(files.get(schPath).toString().replace(head('SYMBOL', 'embedded-sym'),
    row('COMPONENT', 'e1', { attrs: {} }) + head('SYMBOL', 'embedded-sym')));
  files.set(schPath, ambiguous);
  assert.throws(() => resolve(files, inventorySha(files), [{ ...sch, sha256: sha(ambiguous) }]), /repeated atom ID/i);
});
