import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {observeScopedPagePreflight} from '../build/scoped-page-preflight.js';
import {observeProjectReadOnly} from '../build/source-project.js';

const [board_uuid,page_uuid,schematic_uuid]=['a','b','c'].map(c=>c.repeat(16));
const file='Test.eprj3';
const row=(head,body)=>`${JSON.stringify(head)}||${JSON.stringify(body)}|\n`;
const doc=(docType,uuid)=>row({type:'DOCHEAD'},{docType,uuid,client:'fixture'});
const files=new Map([
  [file,Buffer.from(JSON.stringify({format:'folder',profile:{boards:{[board_uuid]:{uuid:board_uuid,title:'Fixture board'}},
    schematics:{[schematic_uuid]:{uuid:schematic_uuid,name:'S',board:board_uuid}},
    sheets:{[page_uuid]:{uuid:page_uuid,schematic_uuid,title:'P'}},pcbs:{},panels:{}}}))],
  ['sch/S/S.ecfg',Buffer.from(doc('SCH',schematic_uuid)+row({type:'META',id:'META',ticket:1},{board:board_uuid}))],
  ['sch/S/P.esch2',Buffer.from(doc('SCH_PAGE',page_uuid))],
  ['notes.md',Buffer.from('retained')],
]);
const inventory_sha256=createHash('sha256').update(JSON.stringify(observeProjectReadOnly(file,files).inventory)).digest('hex');
const request={board_uuid,page_uuid,inventory_sha256};

test('scoped preflight binds one board and page to the pinned complete inventory',()=>{
  const result=observeScopedPagePreflight(file,files,request);
  assert.equal(result.inventory_sha256,inventory_sha256);
  assert.equal(result.inventory.length,files.size);
  assert.deepEqual([result.selected.board_uuid,result.selected.schematic_uuid,result.selected.page_uuid,result.selected.path],
    [board_uuid,schematic_uuid,page_uuid,'sch/S/P.esch2']);
  assert.equal(result.selected.board_title,'Fixture board');
  assert.equal(result.host_verification,'not-run');
  assert.equal(result.engineering_verified,false);
});

test('scoped preflight rejects a wrong board/page or any changed inventory byte',()=>{
  assert.throws(()=>observeScopedPagePreflight(file,files,{...request,board_uuid:'d'.repeat(16)}),/does not belong/);
  assert.throws(()=>observeScopedPagePreflight(file,files,{...request,page_uuid:'d'.repeat(16)}),/does not belong/);
  const changed=new Map(files).set('notes.md',Buffer.from('retained!'));
  assert.throws(()=>observeScopedPagePreflight(file,changed,request),/inventory digest mismatch/);
  assert.throws(()=>observeScopedPagePreflight(file,files,{...request,inventory_sha256:''}),/digest required/);
});
