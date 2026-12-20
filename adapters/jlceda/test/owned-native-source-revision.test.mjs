import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {crc32} from 'node:zlib';
import {verifyOwnedNativeSourceRevision as verify} from '../build/owned-native-source-revision.js';

const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const uuid=letter=>letter.repeat(32);
const project=uuid('a'),board=uuid('b'),schematic=uuid('c'),page=uuid('d'),pcb=uuid('e');
const host_build_sha256='b'.repeat(64);
const row=(type,data,id)=>JSON.stringify({type,...(id?{id,ticket:1}:{})})+'||'+JSON.stringify(data)+'|\n';
const source=(docType,uuid,body='')=>Buffer.from(row('DOCHEAD',{docType,uuid,client:'fixture'})+body);
const keys=['schematic','pcb'];
function archiveFixture(){
  const local=[],directory=[];let offset=0;
  for(const [name,text] of [['project2.json','{}'],['Fixture.epru','fixture']]){
    const n=Buffer.from(name),body=Buffer.from(text),a=Buffer.alloc(30),b=Buffer.alloc(46);
    a.writeUInt32LE(0x04034b50);a.writeUInt16LE(20,4);a.writeUInt32LE(crc32(body),14);
    a.writeUInt32LE(body.length,18);a.writeUInt32LE(body.length,22);a.writeUInt16LE(n.length,26);
    b.writeUInt32LE(0x02014b50);b.writeUInt16LE(20,4);b.writeUInt16LE(20,6);b.writeUInt32LE(crc32(body),16);
    b.writeUInt32LE(body.length,20);b.writeUInt32LE(body.length,24);b.writeUInt16LE(n.length,28);b.writeUInt32LE(offset,42);
    local.push(a,n,body);directory.push(b,n);offset+=a.length+n.length+body.length;
  }
  const cd=Buffer.concat(directory),end=Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);end.writeUInt16LE(2,8);end.writeUInt16LE(2,10);end.writeUInt32LE(cd.length,12);end.writeUInt32LE(offset,16);
  return Buffer.concat([...local,cd,end]);
}
function fixture(){
  const archive=archiveFixture(),manifest_path='fixture.eprj3',acquisition_id='acquisition-1';
  const expected={acquisition_id,archive_sha256:sha(archive),archive_bytes:archive.length,host_build_sha256,board_uuid:board,schematic_document_uuid:page,pcb_document_uuid:pcb};
  const manifest={format:'folder',profile:{boards:{[board]:{uuid:board}},schematics:{[schematic]:{uuid:schematic,name:'Main',board}},
    sheets:{[page]:{uuid:page,title:'Page',schematic_uuid:schematic}},pcbs:{[pcb]:{uuid:pcb,title:'Board',board,parent_uuid:''}},panels:{}}};
  const frozen_files=new Map([[manifest_path,Buffer.from(JSON.stringify(manifest))],['sch/Main/Main.ecfg',source('SCH',schematic,row('META',{board},'META'))],
    ['sch/Main/Page.esch2',source('SCH_PAGE',page)],['pcb/Board.epcb2',source('PCB',pcb)],['auxiliary.txt',Buffer.from('fixture')]]);
  const inventory=[...frozen_files].map(([path,bytes])=>({path,bytes:bytes.length,sha256:sha(bytes)}));
  const host=(key)=>({run_id:`run-${key}`,host_session_id:`session-${key}`,process_identity:`process-${key}`,host_build_sha256});
  const import_event={...host('import'),event_id:'import',sequence:1,outcome:'native-import-succeeded',invocation_id:'invoke-import',
    archive_sha256:expected.archive_sha256,archive_bytes:archive.length,project_uuid:project};
  const save_event={...host('import'),event_id:'save',sequence:2,outcome:'persisted-after-owned-exit',invocation_id:'invoke-save',
    import_event_id:'import',project_uuid:project,folder_identity:'folder-1',manifest_path,inventory:structuredClone(inventory)};
  const freeze_event={event_id:'freeze',sequence:3,save_event_id:'save',source_folder_identity:'folder-1',folder_identity:'folder-1',snapshot_id:'snapshot-1',
    copy_kind:'same-folder',inventory:structuredClone(inventory)};
  const open_event={...host('read'),event_id:'open',sequence:4,outcome:'opened-frozen-folder',freeze_event_id:'freeze',folder_identity:'folder-1',
    snapshot_id:'snapshot-1',project_uuid:project,inventory_before:structuredClone(inventory)};
  const close_event={...host('read'),event_id:'close',sequence:7,outcome:'readback-closed-after-owned-exit',open_event_id:'open',
    folder_identity:'folder-1',inventory_after:structuredClone(inventory)};
  const captures={},exports={};
  for(const [i,side] of keys.entries()){
    const document_uuid=side==='schematic'?page:pcb;
    const active={project_uuid:project,document_uuid,document_type:side==='schematic'?1:3,tab_id:`tab-${i}`};
    const bytes=Buffer.from(JSON.stringify({version:'2.0.0',projectId:project,designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{},
      components:{R:{props:{Designator:'R1'},pinInfoMap:{'1':{number:'1',name:'pin',net:'GND'}}}}}));
    const export_id=`invoke-${side}`,file_identity=`123:${i+456}`;
    exports[side]={...host('read'),event_id:`event-${side}`,sequence:5+i,open_event_id:'open',export_id,file_identity,bytes:bytes.length,
      sha256:sha(bytes),active_before:{...active},active_after:{...active}};
    captures[side]={...host('read'),locator:`${side}.enet`,bytes,export_id,file_identity,document_uuid};
  }
  const bundle={acquisition_id,archive,import_event,save_event,freeze_event,open_event,close_event,exports,frozen_files,
    capture_reader:{read(side,run){assert.equal(run.run_id,open_event.run_id);return captures[side];}}};
  return {expected,bundle,captures,supervisor:{readAcquisition(id){assert.equal(id,acquisition_id);return bundle;}}};
}

test('reconciles complete native lineage without issuing an engineering or authorization verdict',()=>{
  const {expected,supervisor,bundle}=fixture();
  bundle.save_event.inventory.reverse();
  const r=verify(expected,supervisor);
  assert.equal(r.state,'reconciled-native-lineage',r.reason);
  assert.deepEqual(r.captured.map(f=>f.side),keys);
  assert.equal(r.engineering_verified,false);
  assert.equal(verify(expected).stage,'supervisor');
});

test('hashes and matching endpoints do not replace a supervisor native import/save/freeze trail',()=>{
  for(const [stage,mutate] of [
    ['import-save',f=>delete f.bundle.import_event],['import-save',f=>{f.bundle.save_event.import_event_id='another';}],
    ['import-save',f=>{f.bundle.save_event.outcome='save-api-returned';}],['freeze',f=>delete f.bundle.freeze_event],
    ['freeze',f=>{f.bundle.freeze_event.source_folder_identity='preexisting-folder';}],
    ['archive',f=>{f.bundle.archive[0]=0;}],
    ['archive',f=>{f.bundle.archive[0]=0;f.expected.archive_sha256=sha(f.bundle.archive);}]
  ]){
    const f=fixture();mutate(f);const r=verify(f.expected,f.supervisor);
    assert.equal(r.state,'blocked');assert.equal(r.stage,stage,r.reason);
  }
});

test('rejects missing, added and modified full-tree files and checks both sides of the read window',()=>{
  for(const [stage,mutate] of [
    ['freeze',b=>b.frozen_files.set('auxiliary.txt','fixture')],['freeze',b=>b.frozen_files.delete('auxiliary.txt')],['freeze',b=>b.frozen_files.set('extra.txt',Buffer.of(1))],
    ['freeze',b=>b.frozen_files.set('auxiliary.txt',Buffer.from('changed'))],['freeze',b=>b.save_event.inventory.push(b.save_event.inventory[0])],
    ['open-close',b=>b.open_event.inventory_before.pop()],['open-close',b=>{b.close_event.inventory_after[0].sha256='0'.repeat(64);}],
    ['open-close',b=>{b.open_event.folder_identity='unfrozen';}],['open-close',b=>delete b.close_event]
  ]){
    const f=fixture();mutate(f.bundle);const r=verify(f.expected,f.supervisor);
    assert.equal(r.state,'blocked');assert.equal(r.stage,stage,r.reason);
  }
});

test('rejects wrong board, switched tabs, swapped files or events, cross-session seals, and a pre-export close',()=>{
  for(const [stage,mutate] of [
    ['freeze',f=>{f.expected.board_uuid=uuid('f');}],
    ['active-exports',f=>{f.bundle.exports.schematic.active_before.document_uuid=pcb;}],
    ['active-exports',f=>{f.bundle.exports.pcb.active_after.tab_id='switched';}],
    ['active-exports',f=>{f.bundle.exports.pcb.host_session_id='session-other';}],
    ['active-exports',f=>{f.bundle.exports.schematic=f.bundle.exports.pcb;}],
    ['active-exports',f=>{f.captures.schematic=f.captures.pcb;}],
    ['active-exports',f=>{f.captures.pcb.bytes[0]=0;}],
    ['active-exports',f=>{f.bundle.close_event.sequence=5;}]
  ]){
    const f=fixture();mutate(f);const r=verify(f.expected,f.supervisor);
    assert.equal(r.state,'blocked');assert.equal(r.stage,stage,r.reason);
  }
});
