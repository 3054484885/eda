import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {observeScopedEnetContextDiagnostic,observeScopedPagePreflight} from '../build/scoped-page-preflight.js';
import {observeProject,observeProjectReadOnly} from '../build/source-project.js';

const [board_uuid,page_uuid,schematic_uuid,second_page_uuid,pcbUuid,extraUuid]=['a','b','c','d','e','f'].map(c=>c.repeat(16));
const file='Test.eprj3', path='pcb/Board.epcb2';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const row=(head,body)=>`${JSON.stringify(head)}||${JSON.stringify(body)}|\n`;
const doc=(docType,uuid)=>row({type:'DOCHEAD'},{docType,uuid,client:'fixture'});
const meta=(body)=>row({type:'META',id:'META',ticket:1},body);
const pcbHead=doc('PCB',pcbUuid)+meta({title:'Board',board:board_uuid,parent:''});
const big=Buffer.from(pcbHead+row({type:'ATTR',id:'opaque',ticket:2},{value:'x'.repeat(170)}).repeat(100001));
const pcb={path,sha256:sha(big)};
const profile={boards:{[board_uuid]:{uuid:board_uuid,title:'Fixture board'}},
  schematics:{[schematic_uuid]:{uuid:schematic_uuid,name:'S',board:board_uuid}},
  sheets:{[page_uuid]:{uuid:page_uuid,schematic_uuid,title:'A'},[second_page_uuid]:{uuid:second_page_uuid,schematic_uuid,title:'B'}},
  pcbs:{[pcbUuid]:{uuid:pcbUuid,title:'Board',board:board_uuid,parent_uuid:''}},panels:{}};
const manifest=p=>Buffer.from(JSON.stringify({format:'folder',profile:p}));
const files=new Map([[file,manifest(profile)],['sch/S/S.ecfg',Buffer.from(doc('SCH',schematic_uuid)+meta({board:board_uuid}))],
  ['sch/S/A.esch2',Buffer.from(doc('SCH_PAGE',page_uuid))],['sch/S/B.esch2',Buffer.from(doc('SCH_PAGE',second_page_uuid))],
  [path,big],['notes.md',Buffer.from('retained')]]);
const inventory=map=>sha(JSON.stringify([...map].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([path,b])=>({path,bytes:b.length,sha256:sha(b)}))));
const req={board_uuid,page_uuid,second_page_uuid,inventory_sha256:inventory(files),pcb};
const run=(f=files,r=req)=>observeScopedEnetContextDiagnostic(file,f,r);

test('diagnostic pins all siblings while leaving oversized PCB semantics and authority unverified',()=>{
  assert.ok(big.length>16*1024*1024);
  const {first,second}=run();
  assert.deepEqual([first.selected.page_uuid,second.selected.page_uuid],[page_uuid,second_page_uuid]);
  for(const result of [first,second]) {
    assert.equal(result.kind,'isolated-scoped-enet-context-preflight');
    assert.equal(result.diagnostic_pcb.pcb_semantics,'not-run');
    assert.deepEqual(result.diagnostic_pcb.source,{bytes:big.length,sha256:pcb.sha256});
    assert.equal(result.inventory_sha256,req.inventory_sha256);
    assert.equal(result.inventory.length,files.size);
    assert.equal(result.engineering_verified,false);
    assert.equal(Object.hasOwn(result,'source_identity'),false);
    assert.equal(Object.hasOwn(result,'revision_witness'),false);
  }
  assert.throws(()=>observeProject(file,files),/byte limit/);
  assert.throws(()=>observeProjectReadOnly(file,files),/byte limit/);
  assert.throws(()=>observeScopedPagePreflight(file,files,req),/byte limit/);
  assert.throws(()=>run(files,{...req,multiunit:true}),/two distinct/);
});

test('diagnostic rejects altered pinned bytes, wrong board identity, and missing or extra design files',()=>{
  assert.throws(()=>run(files,{...req,pcb:{...pcb,sha256:'0'.repeat(64)}}),/PCB digest mismatch/);
  const wrong=Buffer.from(doc('PCB',pcbUuid)+meta({title:'Board',board:extraUuid,parent:''}));
  assert.throws(()=>run(new Map(files).set(path,wrong),{...req,pcb:{path,sha256:sha(wrong)}}),/PCB META mismatch/);
  const extra=new Map(files).set('pcb/Extra.epcb2',Buffer.from(doc('PCB',extraUuid)));
  assert.throws(()=>run(extra),/Unmapped project design file/);
  const two=new Map(files).set(file,manifest({...profile,pcbs:{...profile.pcbs,[extraUuid]:{uuid:extraUuid,title:'Extra',board:board_uuid,parent_uuid:''}}}));
  assert.throws(()=>run(two),/only PCB/);
  for(const missing of [path,'sch/S/B.esch2']) {
    const incomplete=new Map(files); incomplete.delete(missing);
    assert.throws(()=>run(incomplete),/Missing mapped source/);
  }
  assert.throws(()=>run(new Map(files).set('notes.md',Buffer.from('changed'))),/inventory digest mismatch/);
  assert.throws(()=>run(new Map(files).set('sch/S/B.esch2',Buffer.from(doc('PCB',second_page_uuid)))),/identity mismatch/);
});
