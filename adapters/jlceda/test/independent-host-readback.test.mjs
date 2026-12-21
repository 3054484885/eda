import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeIndependentReadbackReceiptSha256, computeReadbackArtifactPayloadSha256, computeReadbackPayloadSha256, e5InventoryBoundaries, verifyE5InventoryAudit, verifyE5InventoryEndpointsAudit, verifyIndependentHostReadback, verifyE5DualEnetReadback } from '../build/independent-host-readback.js';

const ordinaryConfigPath = 'sch/Main/Main.ecfg';
const readLabels = ['saved_readback','independent_readback'];
const sha = value => createHash('sha256').update(value, 'utf8').digest('hex');

// Synthetic receipts and files only: this fixture does not run or emulate the EDA host.
function syntheticChain({panels={},panelFiles={},blockSymbols={},cbbConfig,frozenSource,singlePage=false}={}) {
  const first = {run_id:'saved-run',pid:201,process_started_ms:100,isolation_root:'D:\\fake\\run-a',project_root:'D:\\fake\\run-a\\project'};
  const second = {run_id:'fresh-run',pid:202,process_started_ms:120,isolation_root:'D:\\fake\\run-b',project_root:'D:\\fake\\run-b\\project'};
  const manifest_path = 'Untitled.eprj3';
  const manifest = JSON.stringify({format:'folder',...(cbbConfig===undefined?{}:{cbb_project:true}),profile:{
    boards:{board:{uuid:'board'}}, schematics:{schematic:{uuid:'schematic',name:'Main',board:'board'}},
    sheets:{alpha:{uuid:'alpha',schematic_uuid:'schematic',title:'A'},...(singlePage?{}:{beta:{uuid:'beta',schematic_uuid:'schematic',title:'B'}})},
    pcbs:{layout:{uuid:'layout',title:'Board',board:'board'}}, panels, blockSymbols,
    simSchematics:{sim:{uuid:'sim',title:'Sim'}}, simulations:{sim1:{uuid:'sim1',simSchematic:'sim',title:'Case1',docType:8}},
  }});
  const contents = {[manifest_path]:manifest, [ordinaryConfigPath]:'schematic metadata', 'sch/Main/A.esch2':'first page',
    'sch/Main/B.esch2':'second page', 'pcb/Board.epcb2':'layout', 'sch/Sim/Sim.ecfg':'simulation metadata',
    'sch/Sim/Case1.esch2':'simulation document', 'README.txt':'auxiliary file', ...panelFiles};
  if (cbbConfig!==undefined) Object.assign(contents,{
    [ordinaryConfigPath]:cbbConfig+source('SCH','schematic',{board:'board'}),
    'sch/Main/A.esch2':source('SCH_PAGE','alpha',{title:'A',schematic:'schematic'}),
    'sch/Main/B.esch2':source('SCH_PAGE','beta',{title:'B',schematic:'schematic'}),
    'pcb/Board.epcb2':source('PCB','layout',{title:'Board',board:'board',parent:''}),
    'sch/Sim/Sim.ecfg':source('SIMULATION_SCH','sim',{title:'Sim'}),
    'sch/Sim/Case1.esch2':source('SIMULATION','sim1',{title:'Case1',simSchematic:'sim',docType:8}),
  });
  if (singlePage) delete contents['sch/Main/B.esch2'];
  if (frozenSource) for (const [path,text] of Object.entries(contents)) frozenSource.set(path,Buffer.from(text));
  const files = Object.keys(contents).sort().map(path => ({path,bytes:Buffer.byteLength(contents[path]),sha256:sha(contents[path])}));
  const snapshot = {id:'frozen-1',scope:'complete-project',manifest_path,files};
  const scope = [ {kind:'manifest',id:manifest_path}, {kind:'inventory',id:'whole-tree'}, {kind:'enet',id:'board-export'},
    {kind:'schematic-config',id:ordinaryConfigPath}, {kind:'schematic-page',id:'sch/Main/A.esch2'}, ...(singlePage?[]:[{kind:'schematic-page',id:'sch/Main/B.esch2'}]), {kind:'pcb-page',id:'pcb/Board.epcb2'},
    {kind:'simulation-file',id:'sch/Sim/Sim.ecfg'}, {kind:'simulation-file',id:'sch/Sim/Case1.esch2'}, ...Object.keys(panelFiles).map(id=>({kind:'panel-file',id})) ];
  const artifacts = scope.map(({kind,id})=>({kind,id,state:'observed',comparison_sha256:kind==='enet'?sha('canonical comparison netlist'):
    kind==='inventory'?sha(JSON.stringify(files)):sha(contents[id])}));
  const readback_observation = {manifest_path,snapshot_id:snapshot.id,capture_id:'capture-1',artifacts:structuredClone(artifacts)};
  const artifact_payload_sha256=computeReadbackArtifactPayloadSha256(artifacts);
  const readback_payload_sha256=computeReadbackPayloadSha256(readback_observation);
  const read = {manifest_path,snapshot_id:snapshot.id,artifacts,artifact_payload_sha256,readback_payload_sha256,readback_observation};
  const labels = ['save','persist','saved_readback','close','exit','freeze','reopen','independent_readback'];
  const steps = Object.fromEntries(labels.map((label,i)=>{
    const run = i<6 ? first : second;
    const payload={receipt_id:label,parent_receipt_id:labels[i-1]??null,run_id:run.run_id,pid:run.pid,
      process_started_ms:run.process_started_ms,observed_ms:i<6?101+i:120+i,project_root:run.project_root,
      ...(label==='saved_readback'||label==='independent_readback'?{artifact_payload_sha256,readback_payload_sha256,manifest_path,snapshot_id:snapshot.id}: {})};
    return [label,{...payload,receipt_sha256:computeIndependentReadbackReceiptSha256(payload)}];
  }));
  const input = {schema_version:1,kind:'independent-host-readback',frozen_manifest_json:manifest,scope,first,second,
    save:{...steps.save,result:'saved'},persist:{...steps.persist,result:'ready',pending_documents:[]},
    saved_readback:{...steps.saved_readback,...structuredClone(read)},close:{...steps.close,result:'project-closed'},
    exit:{...steps.exit,result:'exited',exit_code:0,child_tree:'census-complete',remaining_pids:[]},freeze:{...steps.freeze,snapshot},
    reopen:{...steps.reopen,result:'project-opened',input_origin:'post-exit-frozen-copy',frozen_receipt_id:'freeze',input_snapshot:structuredClone(snapshot)},
    independent_readback:{...steps.independent_readback,...structuredClone(read)}};
  for (const label of labels) input[label].receipt_sha256=computeIndependentReadbackReceiptSha256(input[label]);
  return input;
}

function check(message, code, mutate) {
  test(message,()=>{
    const input=syntheticChain(); mutate(input);
    const outcome=verifyIndependentHostReadback(input);
    assert.equal(outcome.state,'blocked');
    assert.ok(outcome.issues.some(issue=>issue.code===code), JSON.stringify(outcome.issues));
    assert.equal(outcome.source_authenticated,false);
    assert.equal(outcome.engineering_verified,false);
  });
}

function removeScope(input,id) {
  input.scope=input.scope.filter(row=>row.id!==id);
  for(const label of ['saved_readback','independent_readback']) input[label].artifacts=input[label].artifacts.filter(row=>row.id!==id);
}

test('synthetic lifecycle binds all declared artifacts to the post-exit frozen copy',()=>{
  const input=syntheticChain();
  input.reopen.input_snapshot.files.reverse();
  input.reopen.receipt_sha256=computeIndependentReadbackReceiptSha256(input.reopen);
  const outcome=verifyIndependentHostReadback(input);
  assert.equal(outcome.state,'consistent-receipts',JSON.stringify(outcome.issues));
  assert.deepEqual(outcome.issues,[]);
  assert.deepEqual(outcome.counts,{expected:9,saved_observed:9,reopened_observed:9,matched:9});
  assert.equal(outcome.authority,'structural-receipt-correlation-only');
  assert.equal(outcome.source_authenticated,false);
  assert.equal(outcome.engineering_verified,false);
});

for (const [field,value] of [['id','tampered-id'],['state','unknown'],['comparison_sha256',sha('tampered artifact')]]) {
  check(`tampered artifact ${field} fails payload digest`, 'artifact-payload-digest-mismatch', x=>{
    x.independent_readback.artifacts[0][field]=value;
  });
}
check('tampered raw host payload fails payload digest','artifact-payload-digest-mismatch',x=>{
  x.independent_readback.readback_observation.capture_id='tampered-capture';
});
check('tampered receipt field fails receipt digest','receipt-digest-mismatch',x=>{
  x.independent_readback.artifact_payload_sha256=sha('substituted payload');
});
check('missing save','save-not-observed',x=>delete x.save);
check('documents still waiting to persist','persist-not-confirmed',x=>x.persist.pending_documents.push('A'));
check('missing project close','project-close-not-confirmed',x=>delete x.close);
check('remaining child process','process-tree-exit-not-confirmed',x=>x.exit.remaining_pids.push(222));
check('exit lacks child census','process-tree-exit-not-confirmed',x=>x.exit.child_tree='unknown');
check('same PID','run-identity-reused',x=>x.second.pid=x.first.pid);
check('same run ID','run-identity-reused',x=>x.second.run_id=x.first.run_id);
check('nested isolation root','isolation-not-independent',x=>x.second.isolation_root=x.first.isolation_root+'\\sub');
check('C drive isolation','run-path-invalid',x=>x.second.isolation_root='C:\\fake\\run-b');
check('fresh host starts before freeze','fresh-start-not-after-freeze',x=>x.second.process_started_ms=x.freeze.observed_ms-1);
check('original sample substituted at reopen','saved-input-lineage-unconfirmed',x=>x.reopen.input_origin='original-sample-copy');
check('reopen names the wrong frozen receipt','saved-input-lineage-unconfirmed',x=>x.reopen.frozen_receipt_id='exit');
check('changed copied bytes','reopen-inventory-mismatch',x=>x.reopen.input_snapshot.files[0].sha256=sha('changed file'));
check('omitted copied ancillary file','reopen-inventory-mismatch',x=>x.reopen.input_snapshot.files.splice(0,1));
check('omitted schematic page from both readbacks and scope','artifact-file-scope-mismatch',x=>removeScope(x,'sch/Main/B.esch2'));
check('omitted simulation page from both readbacks and scope','artifact-file-scope-mismatch',x=>removeScope(x,'sch/Sim/Case1.esch2'));
check('omitted simulation group from both readbacks and scope','artifact-file-scope-mismatch',x=>removeScope(x,'sch/Sim/Sim.ecfg'));
check('omitted manifest-mapped file from both inventories','manifest-file-scope-unverified',x=>{
  removeScope(x,'sch/Main/B.esch2');
  for(const snap of [x.freeze.snapshot,x.reopen.input_snapshot]) snap.files=snap.files.filter(row=>row.path!=='sch/Main/B.esch2');
});
check('unknown or outside-scope readback','artifact-outside-scope-or-duplicate',x=>x.independent_readback.artifacts.push({kind:'pcb-page',id:'other',state:'observed',comparison_sha256:sha('other')}));
check('unobserved simulation','artifact-observation-incomplete',x=>x.independent_readback.artifacts.at(-1).state='unsupported');
check('duplicate artifactual receipt','artifact-outside-scope-or-duplicate',x=>x.independent_readback.artifacts.push(x.independent_readback.artifacts[0]));
check('reused receipt digest','receipt-reused',x=>x.persist.receipt_sha256=x.save.receipt_sha256);
check('wrong parent chain','receipt-parent-mismatch',x=>x.close.parent_receipt_id='persist');
check('mismatched ENET comparator digest','artifact-readback-mismatch',x=>x.independent_readback.artifacts.find(r=>r.kind==='enet').comparison_sha256=sha('different netlist'));
check('identical inventory receipts can still fail frozen-inventory binding','artifact-frozen-binding-mismatch',x=>{
  for(const label of ['saved_readback','independent_readback']) x[label].artifacts.find(r=>r.kind==='inventory').comparison_sha256=sha('same but unrelated');
});
check('identical source receipts can still fail frozen-file binding','artifact-frozen-binding-mismatch',x=>{
  for(const label of ['saved_readback','independent_readback']) x[label].artifacts.find(r=>r.kind==='schematic-page').comparison_sha256=sha('same but unrelated');
});
check('manifest claims must bind to actual frozen inventory','manifest-file-scope-unverified',x=>x.frozen_manifest_json+=' ');

const panelPath = 'panel/Production.epan2';
const panels = {panel:{uuid:'panel',title:'Production'}};
const panelFiles = {[panelPath]:'opaque panel contents'};
const panelChain = (overrides={}) => syntheticChain({panels,panelFiles,...overrides});

function resealRead(input,label) {
  const read = input[label];
  read.readback_observation.artifacts = structuredClone(read.artifacts);
  read.artifact_payload_sha256 = computeReadbackArtifactPayloadSha256(read.artifacts);
  read.readback_payload_sha256 = computeReadbackPayloadSha256(read.readback_observation);
  read.receipt_sha256 = computeIndependentReadbackReceiptSha256(read);
}

test('mapped panel bytes count as a separate file without granting host or electrical authority',()=>{
  const outcome=verifyIndependentHostReadback(panelChain());
  assert.equal(outcome.state,'consistent-receipts',JSON.stringify(outcome.issues));
  assert.deepEqual(outcome.counts,{expected:10,saved_observed:10,reopened_observed:10,matched:10});
  assert.equal(outcome.authority,'structural-receipt-correlation-only');
  assert.equal(outcome.source_authenticated,false);
  assert.equal(outcome.engineering_verified,false);
});

for (const [description,code,makeInput] of [
  ['missing mapped panel file','manifest-file-scope-unverified',()=>panelChain({panelFiles:{}})],
  ['empty panel file','manifest-file-scope-unverified',()=>panelChain({panelFiles:{[panelPath]:''}})],
  ['unmapped panel file','manifest-file-scope-unverified',()=>panelChain({panels:{}})],
  ['duplicate panel mapping','manifest-file-scope-unverified',()=>panelChain({panels:{...panels,second:{uuid:'second',title:'Production'}}})],
  ['wrong panel document identity','manifest-file-scope-unverified',()=>panelChain({panels:{panel:{uuid:'other',title:'Production'}}})],
  ['unhandled hierarchy','manifest-file-scope-unverified',()=>panelChain({blockSymbols:{block:{uuid:'block'}}})],
  ['panel omitted from both receipts and caller scope','artifact-file-scope-mismatch',()=>{
    const input=panelChain();
    removeScope(input,panelPath);
    for (const label of ['saved_readback','independent_readback']) resealRead(input,label);
    return input;
  }],
  ['reopen omits panel','artifact-coverage-incomplete',()=>{
    const input=panelChain();
    input.independent_readback.artifacts=input.independent_readback.artifacts.filter(row=>row.id!==panelPath);
    resealRead(input,'independent_readback');
    return input;
  }],
  ['both receipts agree on unrelated panel bytes','artifact-frozen-binding-mismatch',()=>{
    const input=panelChain();
    for (const label of ['saved_readback','independent_readback']) {
      input[label].artifacts.find(row=>row.id===panelPath).comparison_sha256=sha('other panel');
      resealRead(input,label);
    }
    return input;
  }],
]) test(description+' is blocked',()=>{
  const outcome=verifyIndependentHostReadback(makeInput());
  assert.equal(outcome.state,'blocked');
  assert.ok(outcome.issues.some(issue=>issue.code===code),JSON.stringify(outcome.issues));
  assert.equal(outcome.issues.some(issue=>issue.code==='artifact-payload-digest-mismatch'||issue.code==='receipt-digest-mismatch'),false);
});

function assertScopeBlocked(input,code,frozenSource) {
  const outcome=verifyIndependentHostReadback(input,frozenSource);
  assert.equal(outcome.state,'blocked');
  assert.ok(outcome.issues.some(issue=>issue.code===code),JSON.stringify(outcome.issues));
  assert.equal(outcome.issues.some(issue=>issue.code==='artifact-payload-digest-mismatch'||issue.code==='receipt-digest-mismatch'),false);
}

test('ordinary schematic config is required even when both receipts and caller scope agree to omit it',()=>{
  const input=syntheticChain();
  removeScope(input,ordinaryConfigPath);
  for (const label of readLabels) resealRead(input,label);
  assertScopeBlocked(input,'artifact-file-scope-mismatch');
});

for (const label of readLabels) test(`${label} must independently account for the ordinary schematic config`,()=>{
  const input=syntheticChain();
  input[label].artifacts=input[label].artifacts.filter(row=>row.id!==ordinaryConfigPath);
  resealRead(input,label);
  assertScopeBlocked(input,'artifact-coverage-incomplete');
});

test('agreement on an unrelated schematic config digest does not bind it to the freeze',()=>{
  const input=syntheticChain();
  for (const label of readLabels) {
    input[label].artifacts.find(row=>row.id===ordinaryConfigPath).comparison_sha256=sha('unrelated config');
    resealRead(input,label);
  }
  assertScopeBlocked(input,'artifact-frozen-binding-mismatch');
});

const docRow=(type,data,fields={})=>JSON.stringify({type,...fields})+'||'+JSON.stringify(data)+'|\n';
const source=(docType,uuid,meta,revision={})=>docRow('DOCHEAD',{docType,uuid,client:'c',...revision})+
  docRow('META',meta,{id:'META',ticket:1});
function cbbChain({embeddedId='symbol'}={}) {
  const frozenSource=new Map();
  const revision={version:'10',updateTime:10};
  const meta={title:'Main',docType:17,source:''};
  const input=syntheticChain({frozenSource,blockSymbols:{symbol:{uuid:'symbol',...revision,...meta}},
    cbbConfig:source('SYMBOL',embeddedId,meta,revision)});
  return {input,frozenSource};
}

test('CBB scope is admitted only with matching frozen bytes and remains structural',()=>{
  const {input,frozenSource}=cbbChain();
  const outcome=verifyIndependentHostReadback(input,frozenSource);
  assert.equal(outcome.state,'consistent-receipts',JSON.stringify(outcome.issues));
  assert.deepEqual(outcome.counts,{expected:9,saved_observed:9,reopened_observed:9,matched:9});
  assert.equal(outcome.authority,'structural-receipt-correlation-only');
  assert.equal(outcome.source_authenticated,false);
  assert.equal(outcome.engineering_verified,false);

  const audit={schema_version:1,kind:'e5-inventory-endpoints',input_sha256:computeReadbackPayloadSha256(input),
    observations:e5InventoryBoundaries.map((boundary,i)=>({boundary,snapshot:i<2?input.freeze.snapshot:input.reopen.input_snapshot}))};
  assert.equal(verifyE5InventoryEndpointsAudit(input,audit,frozenSource),true);
  assert.equal(verifyE5InventoryAudit(input,audit,frozenSource),false);
  assert.equal(verifyE5InventoryAudit(input,audit),false);
  assertScopeBlocked(input,'manifest-file-scope-unverified');
});

test('CBB checkpoint rejects a partial byte inventory or even equal-size changed config bytes',()=>{
  const {input,frozenSource}=cbbChain();
  const partial=new Map(frozenSource);
  partial.delete('README.txt');
  assertScopeBlocked(input,'manifest-file-scope-unverified',partial);

  const oldConfig=frozenSource.get(ordinaryConfigPath);
  const altered=Buffer.from(oldConfig.toString().replace('"uuid":"symbol"','"uuid":"tamper"'));
  assert.equal(altered.length,oldConfig.length);
  assert.notDeepEqual(altered,oldConfig);
  const tampered=new Map(frozenSource).set(ordinaryConfigPath,altered);
  assertScopeBlocked(input,'manifest-file-scope-unverified',tampered);
});

test('CBB checkpoint rejects mismatched embedded identity even when every byte digest matches',()=>{
  const {input,frozenSource}=cbbChain({embeddedId:'tamper'});
  assertScopeBlocked(input,'manifest-file-scope-unverified',frozenSource);
});

// The synthetic export files are independent of the receipt metadata. The
// reader stub deliberately does not check the requested context: the E5
// verifier must check it itself, even if a caller passes the wrong reader.
const enetSides=['schematic','pcb'];
const phaseLabels={saved:'saved_readback',reopened:'independent_readback'};
function enetReadbackChain(singlePage=true) {
  const frozenSource=new Map();
  const input=syntheticChain({frozenSource,singlePage});
  const sources={}, captures={};
  for (const [phase,run] of [['saved',input.first],['reopened',input.second]]) {
    const context={run_id:run.run_id,snapshot_id:input.freeze.snapshot.id,host_session_id:`${phase}-session`,
      project_uuid:`${phase}-project`, schematic_document_uuid:'alpha',pcb_document_uuid:'layout'};
    const phaseCaptures=captures[phase]={};
    sources[phase]={context,reader:{read(side){return phaseCaptures[side];}}};
    for (const side of enetSides) {
      const document_uuid=context[`${side}_document_uuid`];
      const bytes=enetBytes(context.project_uuid,side==='schematic'?'SCH_NET':'PCB_NET');
      phaseCaptures[side]={locator:`${side}.enet`,export_id:`${phase}-${side}-export`,file_identity:`${phase}-${side}-file`,
        run_id:run.run_id,host_session_id:context.host_session_id,document_uuid,bytes};
    }
    resealEnet(input,phase,phaseCaptures);
  }
  return {input,sources,frozenSource,captures};
}

function enetBytes(projectId,net) {
  return Buffer.from(JSON.stringify({version:'2.0.0',projectId,designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{},
    components:{R:{props:{Designator:'R1'},pinInfoMap:{'1':{number:'1',name:'one',net}}}}}));
}

function resealEnet(input,phase,captures) {
  const label=phaseLabels[phase];
  input[label].readback_observation.enet_exports=Object.fromEntries(Object.entries(captures).map(([side,capture])=>[side,{
    export_id:capture.export_id,file_identity:capture.file_identity,document_uuid:capture.document_uuid,
    bytes:capture.bytes.byteLength,sha256:sha(capture.bytes),
  }]));
  resealRead(input,label);
}

test('E5 validates both raw exports in each run and compares each view across runs',()=>{
  const {input,sources,frozenSource,captures}=enetReadbackChain();
  assert.notEqual(sha(captures.saved.schematic.bytes),sha(captures.reopened.schematic.bytes),'project ids are session-specific in this fixture');
  assert.notEqual(sha(captures.saved.schematic.bytes),sha(captures.saved.pcb.bytes),'views need not export identical bytes');
  const result=verifyE5DualEnetReadback(input,sources,frozenSource);
  assert.equal(result.state,'consistent-dual-enet',JSON.stringify(result));
  assert.equal(result.engineering_verified,false);
});

for (const [name,mutate] of [
  ['missing independent source',({sources})=>{delete sources.reopened;}],
  ['missing PCB capture with receipt intact',({captures})=>{delete captures.reopened.pcb;}],
  ['missing PCB capture and receipt agree to omit it',({input,captures})=>{
    delete captures.reopened.pcb;
    resealEnet(input,'reopened',captures.reopened);
  }],
  ['equal-length bytes differ from the seal',({captures})=>{
    const file=captures.saved.schematic, changed=Buffer.from(file.bytes.toString().replace('SCH_NET','ALT_NET'));
    assert.equal(changed.byteLength,file.bytes.byteLength);
    assert.notDeepEqual(changed,file.bytes);
    file.bytes=changed;
  }],
  ['reader returns a different export id',({captures})=>{captures.saved.schematic.export_id='foreign-export';}],
  ['reader returns the first run with the second reader',({sources})=>{sources.reopened.reader=sources.saved.reader;}],
  ['re-sealed PCB capture reuses the first run’s file identity',({input,captures})=>{
    captures.reopened.pcb.file_identity=captures.saved.pcb.file_identity;
    resealEnet(input,'reopened',captures.reopened);
  }],
  ['re-sealed PCB capture has a document UUID absent from the frozen PCB scope',({input,sources,captures})=>{
    captures.reopened.pcb.document_uuid=sources.reopened.context.pcb_document_uuid='other-board';
    resealEnet(input,'reopened',captures.reopened);
  }],
  ['re-sealed schematic capture carries the wrong project UUID',({input,captures})=>{
    captures.reopened.schematic.bytes=enetBytes('wrong-project','SCH_NET');
    resealEnet(input,'reopened',captures.reopened);
  }],
  ['re-sealed PCB capture has different endpoint connectivity',({input,sources,captures})=>{
    captures.reopened.pcb.bytes=enetBytes(sources.reopened.context.project_uuid,'DIFFERENT_NET');
    resealEnet(input,'reopened',captures.reopened);
  }],
]) test('E5 dual ENET blocks '+name,()=>{
  const evidence=enetReadbackChain();
  mutate(evidence);
  assert.equal(verifyIndependentHostReadback(evidence.input,evidence.frozenSource).state,'consistent-receipts',
    'the legacy receipt shape remains internally consistent; this failure must come from dual ENET verification');
  const result=verifyE5DualEnetReadback(evidence.input,evidence.sources,evidence.frozenSource);
  assert.equal(result.state,'blocked',JSON.stringify(result));
  assert.equal(result.engineering_verified,false);
});

for (const side of enetSides) test(`E5 rejects matching ${side} exports with pins but no named nets`,()=>{
  const {input,sources,frozenSource,captures}=enetReadbackChain();
  for (const phase of ['saved','reopened']) {
    captures[phase][side].bytes=enetBytes(sources[phase].context.project_uuid,'');
    resealEnet(input,phase,captures[phase]);
  }
  assert.equal(verifyIndependentHostReadback(input,frozenSource).state,'consistent-receipts',
    'correctly sealed files and a complete lifecycle do not establish that endpoints carry net labels');
  const result=verifyE5DualEnetReadback(input,sources,frozenSource);
  assert.equal(result.state,'blocked',JSON.stringify(result));
  assert.deepEqual(result.issues,[{code:'enet-nonempty-net-endpoints-missing',
    locator:`/saved_readback/readback_observation/enet_exports/${side}`}]);
  assert.equal(result.engineering_verified,false);
});

test('E5 rejects multi-page projects until scope-specific captures are supported',()=>{
  const {input,sources,frozenSource}=enetReadbackChain(false);
  assert.equal(verifyE5DualEnetReadback(input,sources,frozenSource).issues[0].code,'enet-document-scope-unsupported');
});
