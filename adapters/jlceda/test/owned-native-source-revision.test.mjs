import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {crc32} from 'node:zlib';
import {verifyOwnedNativeSourceRevision as verify} from '../build/owned-native-source-revision.js';
import {replayOwnedNativeSourcePair as pair} from '../build/owned-native-source-pair.js';

const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const uuid=letter=>letter.repeat(32);
const project=uuid('a'),board=uuid('b'),schematic=uuid('c'),page=uuid('d'),pcb=uuid('e');
const host_build_sha256='b'.repeat(64);
const row=(type,data,id)=>JSON.stringify({type,...(id?{id,ticket:1}:{})})+'||'+JSON.stringify(data)+'|\n';
const source=(docType,uuid,body='')=>Buffer.from(row('DOCHEAD',{docType,uuid,client:'fixture'})+body);
const keys=['schematic','pcb'];
const attr=(id,parentId,key,value)=>row('ATTR',{parentId,key,value},id);
const schBody=source('SYMBOL','symbol',row('PART',{},'part')+row('PIN',{partId:'part'},'pin')+
  attr('num','pin','Pin Number','1')+attr('name','pin','Pin Name','VDD'));
const pcbBody=source('FOOTPRINT','footprint',row('PAD',{num:'1'},'pad'));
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
    ['sch/Main/Page.esch2',Buffer.concat([schBody,source('SCH_PAGE',page,row('COMPONENT',{partId:'part'},'sch')+
      attr('uid','sch','Unique ID','u')+attr('sym','sch','Symbol','symbol')+attr('dev','sch','Device','device')+
      attr('fp','sch','Footprint',null)+attr('des','sch','Designator','R1'))])],
    ['pcb/Board.epcb2',Buffer.concat([pcbBody,source('PCB',pcb,row('COMPONENT',{},'pcb')+attr('uid','pcb','Unique ID','u')+
      attr('fp','pcb','Footprint','footprint')+attr('dev','pcb','Device','device')+attr('des','pcb','Designator','R1')+
      row('PAD_NET',{padNet:'GND'},JSON.stringify(['PAD_NET','pcb','1','pad'])))])],['auxiliary.txt',Buffer.from('fixture')]]);
  const inventory=[...frozen_files].map(([path,bytes])=>({path,bytes:bytes.length,sha256:sha(bytes)}));
  const host=(key)=>({run_id:`run-${key}`,host_session_id:`session-${key}`,process_identity:`process-${key}`,host_build_sha256});
  const import_event={...host('import'),event_id:'import',sequence:1,outcome:'native-import-succeeded',invocation_id:'invoke-import',
    archive_sha256:expected.archive_sha256,archive_bytes:archive.length,project_uuid:project};
  const save_event={...host('import'),event_id:'save',sequence:4,outcome:'persisted-after-owned-exit',invocation_id:'invoke-save',
    import_event_id:'import',project_uuid:project,folder_identity:'folder-1',manifest_path,inventory:structuredClone(inventory)};
  const freeze_event={event_id:'freeze',sequence:5,save_event_id:'save',source_folder_identity:'folder-1',folder_identity:'folder-1',snapshot_id:'snapshot-1',
    copy_kind:'same-folder',inventory:structuredClone(inventory)};
  const open_event={...host('read'),event_id:'open',sequence:6,outcome:'opened-frozen-folder',freeze_event_id:'freeze',folder_identity:'folder-1',
    snapshot_id:'snapshot-1',project_uuid:project,inventory_before:structuredClone(inventory)};
  const close_event={...host('read'),event_id:'close',sequence:9,outcome:'readback-closed-after-owned-exit',open_event_id:'open',
    folder_identity:'folder-1',inventory_after:structuredClone(inventory)};
  const captures={},exports={},document_saves={};
  for(const [i,side] of keys.entries()){
    const document_uuid=side==='schematic'?page:pcb;
    const active={project_uuid:project,document_uuid,document_type:side==='schematic'?1:3,tab_id:`tab-${i}`};
    const savedTab={...active,tab_id:`save-tab-${i}`};
    document_saves[side]={...host('import'),event_id:`document-save-${side}`,sequence:2+i,import_event_id:'import',
      invocation_id:`invoke-save-${side}`,saved:true,active_before:{...savedTab},active_after:{...savedTab}};
    const bytes=Buffer.from(JSON.stringify({version:'2.0.0',projectId:project,designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{},
      components:{u:{props:{'Unique ID':'u',Designator:'R1',Device:'device',Symbol:'symbol',Footprint:'footprint'},pinInfoMap:{'1':{number:'1',name:'VDD',net:'GND',props:{'Pin Number':'1'}}}}}}));
    const export_id=`invoke-${side}`,file_identity=`123:${i+456}`;
    exports[side]={...host('read'),event_id:`event-${side}`,sequence:7+i,open_event_id:'open',export_id,file_identity,bytes:bytes.length,
      sha256:sha(bytes),active_before:{...active},active_after:{...active}};
    captures[side]={...host('read'),locator:`${side}.enet`,bytes,export_id,file_identity,document_uuid};
  }
  const bundle={acquisition_id,archive,import_event,document_saves,save_event,freeze_event,open_event,close_event,exports,frozen_files,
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
    ['active-exports',f=>{f.bundle.close_event.sequence=7;}]
  ]){
    const f=fixture();mutate(f);const r=verify(f.expected,f.supervisor);
    assert.equal(r.state,'blocked');assert.equal(r.stage,stage,r.reason);
  }
});

test('accepts either document save order and requires both observed page saves',()=>{
  const f=fixture(),{document_saves:saves}=f.bundle;
  [saves.schematic.sequence,saves.pcb.sequence]=[saves.pcb.sequence,saves.schematic.sequence];
  const ok=verify(f.expected,f.supervisor);
  assert.equal(ok.state,'reconciled-native-lineage',ok.reason);
  for(const missing of [b=>delete b.document_saves,b=>delete b.document_saves.pcb]){
    const f=fixture();missing(f.bundle);
    const r=verify(f.expected,f.supervisor);
    assert.equal(r.state,'blocked');assert.equal(r.stage,'import-save',r.reason);
  }
});

test('rejects saves with stale or ambiguous host, page, order, and invocation identities',()=>{
  for(const [label,mutate] of [
    ['wrong import reference',({schematic})=>{schematic.import_event_id='another-import';}],
    ['before import',({pcb})=>{pcb.sequence=0;}],
    ['after persistence',({pcb},b)=>{pcb.sequence=b.save_event.sequence+1;}],
    ['duplicate sequence',({schematic,pcb})=>{pcb.sequence=schematic.sequence;}],
    ['duplicate save event',({schematic,pcb})=>{pcb.event_id=schematic.event_id;}],
    ['duplicate import event',({pcb},b)=>{pcb.event_id=b.import_event.event_id;}],
    ['duplicate save invocation',({schematic,pcb})=>{pcb.invocation_id=schematic.invocation_id;}],
    ['reused import invocation',({pcb},b)=>{pcb.invocation_id=b.import_event.invocation_id;}],
    ['reused persistence invocation',({pcb},b)=>{pcb.invocation_id=b.save_event.invocation_id;}],
    ['different session',({schematic})=>{schematic.host_session_id='session-other';}],
    ['different process',({pcb})=>{pcb.process_identity='process-other';}],
    ['different run',({pcb})=>{pcb.run_id='run-other';}],
    ['different host build',({pcb})=>{pcb.host_build_sha256='0'.repeat(64);}],
    ['different project',({schematic})=>{schematic.active_after.project_uuid=uuid('f');}],
    ['different page',({schematic})=>{schematic.active_before.document_uuid=pcb;}],
    ['wrong document type',({pcb})=>{pcb.active_before.document_type=1;pcb.active_after.document_type=1;}],
    ['switched tab',({pcb})=>{pcb.active_after.tab_id='switched';}],
    ['duplicate tab',({schematic,pcb})=>{pcb.active_before.tab_id=schematic.active_before.tab_id;pcb.active_after.tab_id=schematic.active_after.tab_id;}],
    ['false result',({pcb})=>{pcb.saved=false;}],
    ['boolean-like result',({pcb})=>{pcb.saved='true';}],
  ]){
    const f=fixture();mutate(f.bundle.document_saves,f.bundle);
    const r=verify(f.expected,f.supervisor);
    assert.equal(r.state,'blocked',label);assert.equal(r.stage,'import-save',`${label}: ${r.reason}`);
  }
});

test('rejects ENET export reusing a page save invocation even when its capture agrees',()=>{
  const f=fixture();
  f.bundle.exports.pcb.export_id=f.captures.pcb.export_id=f.bundle.document_saves.schematic.invocation_id;
  const r=verify(f.expected,f.supervisor);
  assert.equal(r.state,'blocked');assert.equal(r.stage,'active-exports',r.reason);
});
const pairInput=f=>({expected:f.expected,supervisor:f.supervisor,snapshotRootSha256:sha('saved snapshot fixture'),
  observation:{authority:'host-readback',evidence_id:'observed-1',observed_value:'saved-v1',locator:'host/readback',verification_state:'observed'}});

test('live handoff uses one verified capture per side and binds the authority to actual snapshot and export seals',()=>{
  const f=fixture(), input=pairInput(f), reads=[];
  const reader=f.bundle.capture_reader;
  f.bundle.capture_reader={read(side,run){reads.push(side);return reader.read(side,run);}};
  const expectedInventory=sha(JSON.stringify([...f.bundle.save_event.inventory].sort((a,b)=>a.path<b.path?-1:1)));
  let calls=0;
  input.authority={verify(claim,run,binding){
    calls++;
    assert.equal(claim.observed_value,'saved-v1');
    assert.equal(run.host_session_id,'session-read');
    assert.equal(binding.snapshot.root_sha256,input.snapshotRootSha256);
    assert.equal(binding.snapshot.inventory_sha256,expectedInventory);
    assert.deepEqual(binding.exports.map(f=>f.file_identity),['123:456','123:457']);
    assert.deepEqual(binding.exports.map(f=>f.sha256),keys.map(side=>sha(f.captures[side].bytes)));
    return {status:'verified',reason:'synthetic independent fixture'};
  }};
  const r=pair(input);
  assert.equal(r.state,'candidate-unreviewed',JSON.stringify(r));
  assert.equal(r.source_revision_verified,true);
  assert.equal(r.engineering_verified,false);
  assert.equal(r.migration_authorized,false);
  assert.equal(calls,1);
  assert.deepEqual(reads,keys);
});

test('handoff blocks history alone, wrong authority, a meddled sibling, and wrong cold tab before promoting a candidate',()=>{
  for(const [stage,mutate] of [
    ['ports',(f,i)=>delete i.supervisor],['ports',(f,i)=>delete i.authority],
    ['authority',(f,i)=>{i.observation.authority='source-commit';}],
    ['freeze',f=>f.bundle.frozen_files.set('auxiliary.txt',Buffer.from('changed'))],
    ['active-exports',f=>{f.bundle.exports.pcb.active_after.tab_id='switched';}],
    ['revision-replay',(f,i)=>{i.authority={verify:()=>({status:'unknown',reason:'no independent revision'})};}]
  ]){
    const f=fixture(), input=pairInput(f);
    input.authority={verify(){assert.fail('invalid lineage must stop before authority');}};
    mutate(f,input);
    const r=pair(input);
    assert.equal(r.state,'blocked');assert.equal(r.stage,stage,JSON.stringify(r));
    assert.equal(r.source_revision_verified,false);assert.equal(r.replay,null);
  }
});

test('separate saved-revision authority rejects a replaced ENET even if its supervisor seal is rewritten',()=>{
  const f=fixture(),input=pairInput(f);
  const original=sha(f.captures.pcb.bytes);
  const payload=JSON.parse(f.captures.pcb.bytes);
  payload.components.u.pinInfoMap['1'].net='DIFFERENT';
  f.captures.pcb.bytes=Buffer.from(JSON.stringify(payload));
  f.bundle.exports.pcb.bytes=f.captures.pcb.bytes.length;
  f.bundle.exports.pcb.sha256=sha(f.captures.pcb.bytes);
  assert.equal(verify(f.expected,f.supervisor).state,'reconciled-native-lineage');
  let calls=0;
  input.authority={verify(_claim,run,binding){
    calls++;
    assert.equal(run.process_identity,'process-read');
    assert.notEqual(binding.exports.find(f=>f.side==='pcb').sha256,original);
    return {status:'conflict',reason:'actual PCB export differs from the independent capture'};
  }};
  const r=pair(input);
  assert.equal(calls,1);
  assert.equal(r.state,'blocked');assert.equal(r.stage,'revision-replay');
  assert.equal(r.verification.statuses.authority,'conflict');
  assert.equal(r.source_revision_verified,false);
});
