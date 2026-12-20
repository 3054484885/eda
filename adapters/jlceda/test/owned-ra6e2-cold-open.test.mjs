import test from 'node:test';
import assert from 'node:assert/strict';
import {COLD_RA6E2 as f, assertColdInventory, assertColdManifest, assertColdTab} from '../build/owned-ra6e2-cold-open.cjs';

const project='a'.repeat(64);
const buildInventory=()=>({inventory_receipt_sha256:f.inventorySha,copy:[
  {path:f.name,bytes:12,sha256:f.manifestSha},
  ...['sch/Schematic1/P1.esch2','pcb/PCB2.epcb2',...Array.from({length:12},(_,i)=>`file-${i}`)]
    .map(path=>({path,bytes:1,sha256:project})),
]});

test('requires the pinned 15-entry inventory, rejects case collisions and wrong page paths',()=>{
  assert.equal(assertColdInventory(buildInventory()).length,15);
  const wrongReceipt=buildInventory();wrongReceipt.inventory_receipt_sha256=project;
  assert.throws(()=>assertColdInventory(wrongReceipt),/fixed 15-file/);
  const missing=buildInventory();missing.copy.pop();
  assert.throws(()=>assertColdInventory(missing),/fixed 15-file/);
  const wrongPage=buildInventory();wrongPage.copy[1].path='sch/Schematic2/P1.esch2';
  assert.throws(()=>assertColdInventory(wrongPage),/expected design file/);
  const duplicate=buildInventory();duplicate.copy[4].path=duplicate.copy[3].path.toUpperCase();
  assert.throws(()=>assertColdInventory(duplicate),/inventory entry/);
});

test('does not accept caller-provided claims in lieu of pinned manifest bytes',()=>{
  assert.throws(()=>assertColdManifest({name:f.name,sha:f.manifestSha},Buffer.from('{}')),/fixed native-import manifest/);
});

test('pins both page identities and distinguishes changed project, wrong board document, and reused tab',()=>{
  const sch={project,uuid:f.schematic,type:1,tab:'tab-1'};
  const pcb={project,uuid:f.pcb,type:3,tab:'tab-2'};
  assert.equal(assertColdTab('schematic',project,sch).board_uuid,f.board);
  assert.equal(assertColdTab('pcb',project,pcb,sch.tab).tab_id,'tab-2');
  assert.throws(()=>assertColdTab('schematic',project,{...sch,project:'b'.repeat(64)}),/Wrong active schematic/);
  assert.throws(()=>assertColdTab('pcb',project,{...pcb,uuid:'0826ab7fe62d4b7d'}),/Wrong active pcb/);
  assert.throws(()=>assertColdTab('pcb',project,{...pcb,type:1}),/Wrong active pcb/);
  assert.throws(()=>assertColdTab('pcb',project,{...pcb,tab:sch.tab},sch.tab),/Wrong active pcb/);
});
