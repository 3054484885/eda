import assert from 'node:assert/strict';
import test from 'node:test';
import {RA6E2_SECOND_PAIR as fixture, assertRa6e2SecondPairSource, assertRa6e2SecondPairActiveTab,
  assertRa6e2SecondPairEnetResponse} from '../build/owned-ra6e2-second-pair.cjs';

const project = 'a'.repeat(64);
const schematic = {uuid:'7981a0a73859af77',project,type:1,tab:'sheet-P1'};
const pcb = {uuid:'0826ab7fe62d4b7d',project,type:3,tab:'board-PCB3'};

test('pins each RA6E2 second pair document on its exact project and tab', () => {
  assert.deepEqual(assertRa6e2SecondPairActiveTab('schematic',project,schematic),schematic);
  assert.deepEqual(assertRa6e2SecondPairActiveTab('pcb',project,pcb,'board-PCB3'),pcb);
  assert.throws(()=>assertRa6e2SecondPairActiveTab('pcb',project,pcb,'previous-PCB3-tab'), /identity mismatch/);
});

test('rejects first-pair identity, a collection UUID masquerading as a page, and changed project, type or tab', () => {
  for (const altered of [
    {...schematic,uuid:'e6a2528e624140759706b28dea1a71e6'},
    {...schematic,uuid:'a3f02ae8238916b9'},
    {...schematic,project:'b'.repeat(64)},
    {...schematic,type:3},
    {...schematic,tab:'a\nb'},
    {...schematic,tab:' P1 '},
    {...schematic,tab:''},
  ]) assert.throws(()=>assertRa6e2SecondPairActiveTab('schematic',project,altered), /identity mismatch/);
  assert.throws(()=>assertRa6e2SecondPairActiveTab('pcb',project,{...pcb,uuid:'ea7c232c881335e0'}), /identity mismatch/);
  assert.throws(()=>assertRa6e2SecondPairActiveTab('first',project,schematic), /Invalid/);
  assert.throws(()=>assertRa6e2SecondPairActiveTab('pcb', 'b'.repeat(16),pcb), /Invalid/);
});

test('rejects alternative source bytes even at the expected manifest length', () => {
  const manifest=Buffer.alloc(4351,0x20);
  manifest.write(JSON.stringify({format:'folder',profile:{}}));
  assert.throws(()=>assertRa6e2SecondPairSource({manifest,schematic:Buffer.alloc(71593),pcb:Buffer.alloc(933639)}),
    /manifest byte identity mismatch/);
});

test('rejects stale ENET tabs, foreign project or document, and malformed envelope sizes before sealing', () => {
  const response={schema_version:1,kind:'active-enet-file',side:'pcb',project_uuid:project,
    document_uuid:fixture.pcb_document_uuid,tab_id:'board-PCB3',byte_length:3,base64:'AAEC'};
  assert.doesNotThrow(()=>assertRa6e2SecondPairEnetResponse('pcb',project,pcb,response));
  for(const diff of [{tab_id:'stale'},{project_uuid:'b'.repeat(64)},{document_uuid:'ea7c232c881335e0'},
    {kind:'project-archive'},{side:'schematic'},{byte_length:0},{byte_length:4},{base64:'AA==AA=='},{schema_version:2}])
    assert.throws(()=>assertRa6e2SecondPairEnetResponse('pcb',project,pcb,{...response,...diff}), /envelope mismatch/);
});
