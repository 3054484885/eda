import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {linkSync, mkdtempSync, realpathSync, readdirSync, rmdirSync, unlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {createOwnedEnetCaptureReader, readOwnedEnetPair} from '../build/owned-dual-enet-files.js';

const names = {schematic: 'schematic.enet', pcb: 'pcb.enet'};
const run = {run_id: 'run-1', host_session_id: 'session-1', project_uuid: 'project-1', schematic_document_uuid: 'sch', pcb_document_uuid: 'board'};
const events = Object.fromEntries(Object.entries(names).map(([side,name]) => [side,{name, export_id: side, run_id: run.run_id,
  host_session_id: run.host_session_id, document_uuid: side === 'schematic' ? 'sch' : 'board'}]));
const netlist = (projectId = run.project_uuid) => JSON.stringify({version:'2.0.0', projectId, designRule:{}, differentialPair:{}, netClass:{}, equalLengthNetGroup:{}, components:{R:{props:{Designator:'R1'},pinInfoMap:{'1':{number:'1',name:'one',net:'GND'}}}}});
function sealedEvents(root) {
  return Object.fromEntries(readOwnedEnetPair(root,names).map(({side,file_identity,bytes}) => [side,{
    ...events[side],file_identity,byte_length:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')
  }]));
}
function fixture(t) {
  const temp = realpathSync.native(tmpdir());
  if (process.platform === 'win32') assert.match(temp, /^D:\\/i, 'Load project-env.ps1 before testing');
  const root = mkdtempSync(join(temp,'m41-enet-pair-'));
  t.after(() => {
    for (const file of readdirSync(root)) unlinkSync(join(root,file));
    rmdirSync(root);
  });
  return root;
}

test('opens distinct files with identical content and binds the parsed project and each event', t => {
  const root = fixture(t);
  for (const file of Object.values(names)) writeFileSync(join(root,file),netlist(),{flag:'wx'});
  const reader = createOwnedEnetCaptureReader(root,sealedEvents(root));
  const sch = reader.read('schematic',run), pcb = reader.read('pcb',run);
  assert.notEqual(sch.file_identity,pcb.file_identity);
  assert.deepEqual(sch.bytes,pcb.bytes);
  sch.bytes.fill(0);
  assert.equal(reader.read('schematic',run).bytes.toString(),netlist());
  assert.equal(reader.read('pcb',{...run,project_uuid:'another'}),undefined);
  assert.equal(reader.read('pcb',{...run,pcb_document_uuid:'sch'}),undefined);
  assert.equal(reader.read('pcb',{...run,host_session_id:'another'}),undefined);
});

test('rejects a hard-linked duplicate and paths outside the owned directory', t => {
  const root = fixture(t);
  writeFileSync(join(root,names.schematic),netlist(),{flag:'wx'});
  linkSync(join(root,names.schematic),join(root,names.pcb));
  assert.throws(() => readOwnedEnetPair(root,names), /same file/);
  assert.throws(() => readOwnedEnetPair(root,{...names,pcb:'../escape.enet'}), /direct ENET names/);
});

test('rejects an empty file, plain text and mismatched project IDs', t => {
  const root = fixture(t);
  writeFileSync(join(root,names.schematic),netlist(),{flag:'wx'});
  const pcb = join(root,names.pcb);
  writeFileSync(pcb,'',{flag:'wx'});
  assert.throws(() => createOwnedEnetCaptureReader(root,events), /Invalid owned ENET input/);
  writeFileSync(pcb,'netlist');
  assert.throws(() => createOwnedEnetCaptureReader(root,events), /endpoint graph/);
  writeFileSync(pcb,netlist('other-project'));
  assert.throws(() => createOwnedEnetCaptureReader(root,events), /project identities differ/);
});

test('rejects changed export bytes or a replaced file after the supervisor seals each export', t => {
  const root = fixture(t);
  for (const file of Object.values(names)) writeFileSync(join(root,file),netlist(),{flag:'wx'});
  const sealed = sealedEvents(root);
  writeFileSync(join(root,names.pcb),netlist().replace('GND','VDD'));
  const changed = createOwnedEnetCaptureReader(root,sealed);
  assert.ok(changed.read('schematic',run));
  assert.equal(changed.read('pcb',run),undefined);
  const replacement = join(root,'replacement.enet');
  writeFileSync(replacement,netlist(),{flag:'wx'});
  unlinkSync(join(root,names.pcb));
  linkSync(replacement,join(root,names.pcb));
  assert.equal(createOwnedEnetCaptureReader(root,sealed).read('pcb',run),undefined);
});

test('rejects a supported v2 structure with no endpoints', t => {
  const root = fixture(t);
  writeFileSync(join(root,names.schematic),netlist(),{flag:'wx'});
  writeFileSync(join(root,names.pcb),JSON.stringify({...JSON.parse(netlist()),components:{}}),{flag:'wx'});
  assert.throws(() => createOwnedEnetCaptureReader(root,sealedEvents(root)), /endpoint graph/);
});