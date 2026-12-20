import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,lstatSync,writeFileSync,unlinkSync,rmdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {getRa6e2SingleControl,assertRa6e2SingleControlActiveTab,assertRa6e2SingleControlEnetResponse,
  assertRa6e2SingleControlSealedFile,assertRa6e2SingleControlSource} from '../build/owned-ra6e2-second-pair.cjs';

const sch='ra6e2-single-schematic1-p1-enet', pcb='ra6e2-single-pcb3-enet';
const project='a'.repeat(64), schDoc='e6a2528e624140759706b28dea1a71e6', pcbDoc='0826ab7fe62d4b7d';

test('single controls admit only the exact operation names and target documents', () => {
  assert.equal(getRa6e2SingleControl(sch).uuid,schDoc);
  assert.equal(getRa6e2SingleControl(pcb).uuid,pcbDoc);
  for(const op of ['ra6e2-second-pair-enet', 'Schematic1P1', pcbDoc, '__proto__']) {
    assert.equal(getRa6e2SingleControl(op),undefined);
    assert.throws(()=>assertRa6e2SingleControlSource(op,Buffer.alloc(0),Buffer.alloc(0)),/Unknown/);
  }
  assert.throws(()=>assertRa6e2SingleControlSource(pcb,Buffer.alloc(4351),Buffer.alloc(933639)),/manifest byte identity mismatch/);
});

test('reject nearest alternative page and board, changed tab, or file returned from an unselected tab', () => {
  const active={uuid:schDoc,project,type:1,tab:'target-tab'};
  assert.deepEqual(assertRa6e2SingleControlActiveTab(sch,project,active),active);
  assert.throws(()=>assertRa6e2SingleControlActiveTab(sch,project,{...active,uuid:'7981a0a73859af77'}),/identity mismatch/);
  assert.throws(()=>assertRa6e2SingleControlActiveTab(pcb,project,{...active,uuid:'ea7c232c881335e0',type:3}),/identity mismatch/);
  assert.throws(()=>assertRa6e2SingleControlActiveTab(sch,project,active,'old-tab'),/identity mismatch/);
  const file={schema_version:1,kind:'active-enet-file',side:'schematic',project_uuid:project,document_uuid:schDoc,
    tab_id:'target-tab',byte_length:3,base64:'AAEC'};
  assert.doesNotThrow(()=>assertRa6e2SingleControlEnetResponse(sch,project,active,file));
  assert.throws(()=>assertRa6e2SingleControlEnetResponse(sch,project,active,{...file,tab_id:'old-tab'}),/envelope mismatch/);
});

test('reopens only the selected ENET and rejects a wrong receipt or same-size content change', () => {
  const temp=tmpdir();
  if(process.platform === 'win32') assert.match(temp,/^D:[\\/]/i,'Load the project environment before running tests');
  const dir=mkdtempSync(join(temp,'ra6e2-single-enet-'));
  const file=join(dir,'pcb.enet'), bytes=Buffer.from('{}','utf8');
  try {
    writeFileSync(file,bytes,{flag:'wx'});
    const stats=lstatSync(file,{bigint:true}), expected={run_id:'control-run',host_session_id:'control-session'};
    const receipt={...expected,name:'pcb.enet',document_uuid:pcbDoc,file_identity:`${stats.dev}:${stats.ino}`,
      byte_length:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
    assert.doesNotThrow(()=>assertRa6e2SingleControlSealedFile(pcb,dir,expected,receipt));
    assert.throws(()=>assertRa6e2SingleControlSealedFile(pcb,dir,expected,{...receipt,name:'../pcb.enet'}),/receipt mismatch/);
    assert.throws(()=>assertRa6e2SingleControlSealedFile(pcb,dir,expected,{...receipt,host_session_id:'other'}),/receipt mismatch/);
    writeFileSync(file,'[]');
    assert.throws(()=>assertRa6e2SingleControlSealedFile(pcb,dir,expected,receipt),/changed during read/);
  } finally { unlinkSync(file); rmdirSync(dir); }
});
