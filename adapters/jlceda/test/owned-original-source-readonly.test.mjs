import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {EventEmitter} from 'node:events';
import vm from 'node:vm';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {observeProjectReadOnly} from '../build/source-project.js';
import {parseOriginalReadonlyCliArgs,sanitizeOriginalReadonlyChildEnv,superviseOriginalReadonlyChild,
  evaluateOriginalReadonlyLifecycle} from '../build/owned-original-source-readonly-cli.js';

const require=createRequire(import.meta.url);
const {parseOriginalReadonlyRequest,validateOriginalReadonlySnapshot,validateOriginalReadonlyArtifact,
  captureOriginalReadonlyArtifact,exportOwnedProjectArchive,validateProjectExportRequest}=require('../build/owned-project-export.cjs');
const {invokeOriginalReadonlyArtifact,captureOriginalReadonlyStages}=require('../build/owned-editor-probe.cjs');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const projectId=hash('D:\\original-source'),boardId='b'.repeat(16),pageId='c'.repeat(32),schematicId='d'.repeat(32),tabId='original-tab';
const runId='10000000-0000-4000-8000-000000000001',oldReadbackId='10000000-0000-4000-8000-000000000002';
const manifestName='Original.eprj3',projectPath='D:\\original-source\\'+manifestName;
const row=(head,body)=>JSON.stringify(head)+'||'+JSON.stringify(body)+'|\n';
const doc=(docType,uuid)=>row({type:'DOCHEAD'},{docType,uuid,client:'fixture'});
function snapshot(){
  return new Map([
    [manifestName,Buffer.from(JSON.stringify({format:'folder',profile:{boards:{[boardId]:{uuid:boardId,title:'Original board'}},
      schematics:{[schematicId]:{uuid:schematicId,name:'S',board:boardId}},sheets:{[pageId]:{uuid:pageId,schematic_uuid:schematicId,title:'P'}},pcbs:{},panels:{}}}))],
    ['sch/S/S.ecfg',Buffer.from(doc('SCH',schematicId)+row({type:'META',id:'META',ticket:1},{board:boardId}))],
    ['sch/S/P.esch2',Buffer.from(doc('SCH_PAGE',pageId))],
    ['notes.md',Buffer.from('complete inventory includes auxiliary bytes')],
  ]);
}
function requestFor(files=snapshot(),patch={}){
  const inventory=observeProjectReadOnly(manifestName,files).inventory;
  return {schema_version:1,kind:'owned-original-source-readonly-request',operation:'capture-original-source',run_id:runId,
    project_path:projectPath,project_uuid:projectId,board_uuid:boardId,page_uuid:pageId,manifest_sha256:hash(files.get(manifestName)),
    inventory_sha256:hash(JSON.stringify(inventory)),inventory,reconciles_readback_id:oldReadbackId,reconciles_receipt_sha256:'e'.repeat(64),...patch};
}
const context={project_uuid:projectId,page_uuid:pageId,tab_id:tabId,document_type:1};
const netlist=JSON.stringify({version:'2.0.0',projectId,components:{instance:{props:{Designator:'R1'},pinInfoMap:{'1':{number:'1',name:'1',net:'VDD'}}}}})+'\r\n';
const stageBytes={source:Buffer.from('x'.repeat(701007)),enet:Buffer.from(netlist),epro2:Buffer.from([80,75,3,4,1,2,3])};
const artifact=(stage,bytes=stageBytes[stage])=>({schema_version:1,kind:'owned-original-source-readonly-artifact',stage,
  before:{...context},after:{...context},file:{size:bytes.length,base64:bytes.toString('base64')}});

test('original readonly request binds exactly thirteen fields and retains reconciliation as an unverified reference',()=>{
  const request=requestFor(),parsed=parseOriginalReadonlyRequest(JSON.stringify(request));
  assert.equal(Object.keys(parsed).length,13);assert.equal(Object.isFrozen(parsed),true);assert.deepEqual(parsed,request);
  for(const patch of [{schema_version:true},{kind:'other'},{operation:'save-close'},{run_id:'bad'},
    {project_uuid:'A'.repeat(64)},{page_uuid:'c'.repeat(16)},{board_uuid:'board'},{manifest_sha256:'z'.repeat(64)},
    {inventory_sha256:'bad'},{reconciles_readback_id:'bad'},{reconciles_receipt_sha256:'bad'},
    {project_path:'C:\\original\\Original.eprj3'},{project_path:'D:\\original\\..\\Original.eprj3'},
    {project_path:'D:\\original\\Original.zip'},{extra:true}])
    assert.throws(()=>parseOriginalReadonlyRequest(JSON.stringify({...request,...patch})),JSON.stringify(patch));
  for(const raw of ['\ufeff'+JSON.stringify(request),JSON.stringify(request)+'true',
    JSON.stringify(request).replace('"run_id":','"run_id":"'+runId+'","run_\\u0069d":')])
    assert.throws(()=>parseOriginalReadonlyRequest(raw));
});

test('snapshot verification binds every file hash plus manifest board/page membership',async()=>{
  const files=snapshot(),request=requestFor(files),verified=await validateOriginalReadonlySnapshot(request,files);
  assert.equal(verified.inventory_sha256,request.inventory_sha256);
  assert.equal(verified.inventory.find(row=>row.path===manifestName).sha256,request.manifest_sha256);
  assert.deepEqual(verified.inventory,request.inventory);assert.equal(verified.selected.board_uuid,boardId);
  assert.equal(verified.selected.page_uuid,pageId);assert.equal(verified.selected.path,'sch/S/P.esch2');
  const changed=new Map(files).set('notes.md',Buffer.from('different bytes'));
  await assert.rejects(()=>validateOriginalReadonlySnapshot(request,changed));
  const partial=new Map(files);partial.delete('notes.md');await assert.rejects(()=>validateOriginalReadonlySnapshot(request,partial));
  for(const patch of [{manifest_sha256:'f'.repeat(64)},{board_uuid:'f'.repeat(16)},{page_uuid:'f'.repeat(32)},
    {project_path:'D:\\original-source\\Different.eprj3'},{inventory:request.inventory.slice(1)},
    {inventory:[...request.inventory,{...request.inventory[0]}]}])
    await assert.rejects(()=>validateOriginalReadonlySnapshot({...request,...patch},files),JSON.stringify(patch));
});

test('inventory rows reject duplicate decoded fields, unknown shape, unsafe paths and partial claims',()=>{
  const request=requestFor(),first=request.inventory[0];
  for(const inventory of [[],[...request.inventory,{...first}],request.inventory.map((r,i)=>i?r:{...r,extra:true}),
    request.inventory.map((r,i)=>i?r:{...r,path:'../outside'}),request.inventory.map((r,i)=>i?r:{...r,bytes:null}),
    request.inventory.map((r,i)=>i?r:{...r,sha256:'unknown'}),request.inventory.map((r,i)=>i?r:{...r,bytes:-1})])
    assert.throws(()=>parseOriginalReadonlyRequest(JSON.stringify({...request,inventory})));
  const duplicated=JSON.stringify(request).replace('"bytes":','"bytes":0,"b\\u0079tes":');
  assert.throws(()=>parseOriginalReadonlyRequest(duplicated));
});

for(const stage of ['source','enet','epro2'])test(stage+' artifact validation returns exact original bytes and rejects context, shape and size drift',()=>{
  const request=requestFor(),valid=artifact(stage);assert.deepEqual(validateOriginalReadonlyArtifact(valid,request,stage),stageBytes[stage]);
  for(const patch of [{stage:stage==='source'?'enet':'source'},{kind:'other'},{extra:true},
    {before:{...context,project_uuid:'f'.repeat(64)},after:{...context,project_uuid:'f'.repeat(64)}},
    {before:{...context,page_uuid:'f'.repeat(32)},after:{...context,page_uuid:'f'.repeat(32)}},
    {after:{...context,tab_id:'other'}},{before:{...context,tab_id:''},after:{...context,tab_id:''}},
    {after:{...context,document_type:2}},{file:{...valid.file,size:valid.file.size+1}},
    {file:{...valid.file,base64:valid.file.base64+'='}},{file:{...valid.file,sha256:hash(stageBytes[stage])}}])
    assert.throws(()=>validateOriginalReadonlyArtifact({...valid,...patch},request,stage));
});

test('new source budget accepts 701007 bytes while the existing v1 source budget still rejects that payload',async()=>{
  const request=requestFor(),large=stageBytes.source;assert.ok(large.length>512*1024&&large.length<8*1024*1024);
  assert.deepEqual(validateOriginalReadonlyArtifact(artifact('source'),request,'source'),large);
  const legacy={schema_version:1,kind:'owned-project-export-request',page:{project_uuid:projectId,page_uuid:pageId},maxBytes:32,archiveOnly:true,capturePageSource:true};
  assert.deepEqual(validateProjectExportRequest(legacy,legacy.page),legacy);
  let archiveCalls=0;const old=await exportOwnedProjectArchive({dmt_SelectControl:{getCurrentDocumentInfo:async()=>({uuid:pageId,parentProjectUuid:projectId,tabId,documentType:1})},
    sys_FileManager:{getDocumentSource:async()=>large.toString(),getProjectFileByProjectUuid:async()=>{archiveCalls++;return new File(['abc'],'x.epro2');}}},legacy);
  assert.equal(old.status,'incomplete');assert.match(old.error,/budget|524288/);assert.equal(archiveCalls,0);
});

test('artifact budgets and ENET decoded duplicate fields are rejected independently of coherent base64 lengths',()=>{
  const request=requestFor();
  for(const [stage,max] of [['source',8*1024*1024],['enet',4*1024*1024],['epro2',4*1024*1024]])
    assert.throws(()=>validateOriginalReadonlyArtifact(artifact(stage,Buffer.alloc(max+1,65)),request,stage));
  for(const text of [netlist.replace(projectId,'f'.repeat(64)),`{"projectId":"${projectId}","components":{},"compone\\u006ets":{}}`,
    JSON.stringify({projectId,components:[]}),JSON.stringify({projectId,components:{},extra:true})])
    assert.throws(()=>validateOriginalReadonlyArtifact(artifact('enet',Buffer.from(text)),request,'enet'));
});

function captureFixture(patch={}){
  const events=[];let projectReads=0,documentReads=0;
  const api={dmt_Project:{getCurrentProjectInfo:async()=>{events.push('project');return {uuid:++projectReads===patch.wrongProjectAt?'f'.repeat(64):projectId};}},
    dmt_SelectControl:{getCurrentDocumentInfo:async()=>{events.push('document');return {uuid:pageId,parentProjectUuid:projectId,tabId,documentType:1,
      ...(++documentReads===patch.wrongDocumentAt?patch.documentPatch??{tabId:'other'}:{})};}},
    sch_Document:{waitForAllDocsConsistent:async()=>{events.push('canvas');return {ok:true,timeout:false};},save:async()=>assert.fail('save forbidden')},
    dmt_EditorControl:{closeDocument:async()=>assert.fail('close forbidden'),openDocument:async()=>assert.fail('open forbidden')},
    sys_FileManager:{getDocumentSource:async()=>{events.push('source');return stageBytes.source.toString();},
      getProjectFileByProjectUuid:async(...args)=>{events.push('epro2');return new File([stageBytes.epro2],'D:\\full-name.epro2');},
      importProjectByProjectFile:async()=>assert.fail('import forbidden')},
    sch_Netlist:{getNetlist:async format=>{assert.equal(format,'JLCEDA');events.push('enet');return netlist;}}};
  return {api,events};
}

for(const stage of ['source','enet','epro2'])test('actual renderer '+stage+' capture uses read-only APIs under a pinned source context',async()=>{
  const f=captureFixture(),request=requestFor(),result=await captureOriginalReadonlyArtifact(f.api,request,stage);
  assert.deepEqual(validateOriginalReadonlyArtifact(result,request,stage),stageBytes[stage]);
  assert.equal(f.events.filter(e=>e===stage).length,1);assert.equal(f.events.filter(e=>['source','enet','epro2'].includes(e)).length,1);
  assert.ok(f.events.indexOf('project')<f.events.indexOf(stage));assert.ok(f.events.lastIndexOf('document')>f.events.indexOf(stage));
});

for(const patch of [{wrongProjectAt:1},{wrongDocumentAt:1,documentPatch:{uuid:'f'.repeat(32)}},
  {wrongDocumentAt:1,documentPatch:{documentType:2}},{wrongDocumentAt:2,documentPatch:{tabId:'other'}}])
  test('actual renderer rejects wrong source context '+JSON.stringify(patch),async()=>{
    const f=captureFixture(patch);await assert.rejects(()=>captureOriginalReadonlyArtifact(f.api,requestFor(),'source',context));
    assert.equal(f.events.filter(e=>e==='enet'||e==='epro2').length,0);
  });

test('the actual renderer timeout latches before a late source result and cannot read another context or stage',async()=>{
  let release;const f=captureFixture(),timers=new Map();let nextTimer=0;
  f.api.sys_FileManager.getDocumentSource=async()=>{f.events.push('source');return new Promise(resolve=>{release=resolve;});};
  const sandbox=vm.createContext({TextEncoder,TextDecoder,Uint8Array,File,btoa,Date,
    setTimeout:(fn,ms)=>{const id=++nextTimer;timers.set(id,{fn,ms});return id;},clearTimeout:id=>timers.delete(id)});
  const actual=vm.runInContext('('+captureOriginalReadonlyArtifact.toString()+')',sandbox);
  const running=actual(f.api,requestFor(),'source',context);
  for(let i=0;i<30&&!release;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(typeof release,'function');assert.equal(timers.size,1);const timer=[...timers.values()][0];assert.ok(timer.ms>0&&timer.ms<=8000);
  const before=[...f.events];timer.fn();await assert.rejects(running,/timed out|stopped|deadline/i);
  release(stageBytes.source.toString());await new Promise(resolve=>setImmediate(resolve));await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(f.events,before);assert.equal(timers.size,0);assert.equal(f.events.filter(event=>['source','enet','epro2'].includes(event)).length,1);
});

test('fresh hidden source stage opens only the manifest-selected page after exact project tree membership',async()=>{
  const f=captureFixture(),request={...requestFor(),schematic_uuid:schematicId,board_title:'Original board'};
  const tree={uuid:projectId,itemType:'Project',data:[{uuid:boardId,itemType:'Board',name:'Original board',parentProjectUuid:projectId,
    schematic:{uuid:schematicId,itemType:'Schematic',parentProjectUuid:projectId,parentBoardName:'Original board',
      page:[{uuid:pageId,itemType:'Schematic Page',parentSchematicUuid:schematicId}]}}]};
  f.api.dmt_Project.getCurrentProjectInfo=async()=>{f.events.push('project');return tree;};
  f.api.dmt_Project.getReadyState=async id=>{assert.equal(id,projectId);f.events.push('ready');return 'ready';};
  f.api.dmt_EditorControl.openDocument=async id=>{assert.equal(id,pageId);f.events.push('open');return tabId;};
  f.api.dmt_EditorControl.waitForDocumentReady=async(id,ms)=>{assert.equal(id,tabId);assert.equal(ms,5000);f.events.push('page-ready');return true;};
  const result=await captureOriginalReadonlyArtifact(f.api,request,'source');
  assert.deepEqual(validateOriginalReadonlyArtifact(result,request,'source'),stageBytes.source);assert.equal(f.events.filter(e=>e==='open').length,1);
  assert.ok(f.events.indexOf('ready')<f.events.indexOf('open'));assert.ok(f.events.indexOf('page-ready')<f.events.indexOf('source'));
  tree.data[0].schematic.page[0].parentSchematicUuid='f'.repeat(32);f.events.length=0;
  await assert.rejects(()=>captureOriginalReadonlyArtifact(f.api,request,'source'),/membership/);assert.equal(f.events.includes('open'),false);assert.equal(f.events.includes('source'),false);
});

function artifactDirectory(t){
  const parent=path.resolve(os.tmpdir());assert.equal(path.parse(parent).root.toLowerCase(),'d:\\','project-env must keep test artifacts on D:');
  const root=fs.mkdtempSync(path.join(parent,'original-readonly-qa-'));
  t.after(()=>{const resolved=fs.realpathSync(root);assert.ok(resolved.startsWith(parent+path.sep));fs.rmSync(resolved,{recursive:true,force:true});});
  return root;
}

test('the production three-stage consumer writes exact bytes, reads them back, and retains only metadata in its receipt',async t=>{
  const root=artifactDirectory(t),stages=[],request=requestFor();
  const report=await captureOriginalReadonlyStages(root,async(stage,expected)=>{stages.push(stage);if(stage!=='source')assert.deepEqual(expected,context);
    return {payload:artifact(stage),bytes:stageBytes[stage],invocation_id:'invocation-'+stage};},request);
  assert.deepEqual(stages,['source','enet','epro2']);assert.equal(report.contract,'original-source-readonly-v1');assert.equal(report.artifacts.length,3);
  for(const [stage,name] of [['source','source-page.esch2'],['enet','source.enet'],['epro2','project.epro2']]){
    assert.deepEqual(fs.readFileSync(path.join(root,name)),stageBytes[stage]);const observed=report.artifacts.find(a=>a.stage===stage);
    assert.equal(observed.path,name);assert.equal(observed.bytes,stageBytes[stage].length);assert.equal(observed.sha256,hash(stageBytes[stage]));
    assert.deepEqual(observed.before,context);assert.deepEqual(observed.after,context);assert.equal(observed.invocation_id,'invocation-'+stage);
  }
  const serialized=JSON.stringify(report);assert.ok(serialized.length<4096);assert.equal(serialized.includes('base64'),false);assert.equal(serialized.includes(stageBytes.source.toString('base64').slice(0,200)),false);
  const journal=fs.readFileSync(path.join(root,'original-source-readonly-artifacts.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(journal,report.artifacts);
});

test('stage drift or conflicting transport bytes stops before later artifact files can be created',async t=>{
  for(const failure of ['context','bytes']){
    const root=path.join(artifactDirectory(t),failure);fs.mkdirSync(root);const calls=[];
    await assert.rejects(()=>captureOriginalReadonlyStages(root,async stage=>{calls.push(stage);const payload=artifact(stage);
      if(stage==='enet'&&failure==='context')payload.before.tab_id=payload.after.tab_id='different';
      return {payload,bytes:stage==='enet'&&failure==='bytes'?Buffer.from('different'):stageBytes[stage],invocation_id:'i'};},requestFor()));
    assert.deepEqual(calls,['source','enet']);assert.deepEqual(fs.readdirSync(root).sort(),['original-source-readonly-artifacts.jsonl','source-page.esch2']);
    const journal=fs.readFileSync(path.join(root,'original-source-readonly-artifacts.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(journal.length,1);assert.equal(journal[0].stage,'source');assert.equal(journal[0].sha256,hash(stageBytes.source));assert.equal(journal[0].invocation_id,'i');
  }
});

test('a timed-out actual handshake cannot continue the three-stage consumer after a late source frame',async t=>{
  const root=artifactDirectory(t),ipc=new EventEmitter(),stages=[];let input,emitLate;
  const contents={id:17,executeJavaScript:async()=>{emitLate=()=>ipc.emit('cliResult',{sender:{id:17}},JSON.stringify({sessionId:'s',invocationId:input.invocationId,reply:{ok:true,json:JSON.stringify(artifact('source'))}}));return {ok:true,accepted:true,invocationId:input.invocationId};}};
  await assert.rejects(()=>captureOriginalReadonlyStages(root,async(stage,expected)=>{stages.push(stage);return invokeOriginalReadonlyArtifact(ipc,contents,value=>{input=value;return 'factory';},'s',requestFor(),stage,20,expected);},requestFor()),/timed out/);
  assert.deepEqual(stages,['source']);assert.deepEqual(fs.readdirSync(root),[]);assert.equal(ipc.listenerCount('cliResult'),0);
  emitLate();await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(stages,['source']);assert.deepEqual(fs.readdirSync(root),[]);
});

test('an invalid raw ENET fails its own stage and never requests the original EPRO2 export',async t=>{
  const request=requestFor(),stages=[],root=artifactDirectory(t);
  await assert.rejects(()=>captureOriginalReadonlyStages(root,async stage=>{
    stages.push(stage);if(stage==='enet')throw Error('ENET project identity mismatch');return {payload:artifact(stage),bytes:stageBytes[stage],invocation_id:'i'};
  },request),/ENET project identity mismatch/i);
  assert.deepEqual(stages,['source','enet']);
  const journal=fs.readFileSync(path.join(root,'original-source-readonly-artifacts.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(journal.length,1);assert.equal(journal[0].stage,'source');
});

test('a matching renderer frame containing an explicit failed stage is rejected once and cleaned up',async()=>{
  const ipc=new EventEmitter(),request=requestFor();let input,executions=0;
  const contents={id:17,executeJavaScript:async()=>{executions++;ipc.emit('cliResult',{sender:{id:17}},JSON.stringify({sessionId:'failed-session',invocationId:input.invocationId,
    reply:{ok:false,code:'EXECUTION_ERROR',message:'enet failed'}}));return {ok:true,accepted:true,invocationId:input.invocationId};}};
  await assert.rejects(()=>invokeOriginalReadonlyArtifact(ipc,contents,value=>{input=value;return 'factory';},'failed-session',request,'enet',100,context),/Original enet renderer failed: enet failed/);
  assert.equal(input.args.stage,'enet');assert.equal(executions,1);assert.equal(ipc.listenerCount('cliResult'),0);
});

function transport(stage,change=()=>{},timeoutMs=100){
  const ipc=new EventEmitter(),request=requestFor();let input,executions=0;
  const contents={id:17,executeJavaScript:async()=>{executions++;const frame={sessionId:'original-session',invocationId:input.invocationId,
    reply:{ok:true,json:JSON.stringify(artifact(stage))}};change(frame);ipc.emit('cliResult',{sender:{id:17}},JSON.stringify(frame));return {ok:true,accepted:true,invocationId:input.invocationId};}};
  return {ipc,request,get input(){return input;},get executions(){return executions;},run:()=>invokeOriginalReadonlyArtifact(ipc,contents,value=>{input=value;return 'factory';},'original-session',request,stage,timeoutMs,context)};
}

test('new source transport accepts a 701007-byte artifact frame without widening the old handshake budget',async()=>{
  const f=transport('source'),result=await f.run();assert.deepEqual(result.bytes,stageBytes.source);assert.equal(f.executions,1);assert.equal(f.ipc.listenerCount('cliResult'),0);
  assert.equal(result.payload.stage,'source');assert.deepEqual(f.input.args.request,f.request);assert.equal(f.input.args.stage,'source');
  assert.equal(f.input.maxResultBytes,12*1024*1024);
});

for(const stage of ['enet','epro2'])test(stage+' transport has its own six MiB frame ceiling',async()=>{
  const f=transport(stage);await f.run();assert.equal(f.input.maxResultBytes,6*1024*1024);assert.equal(f.executions,1);
});

test('transport timeout removes its correlation listener and ignores a later matching frame without replay',async()=>{
  const ipc=new EventEmitter(),request=requestFor();let input,executions=0,late;
  const contents={id:17,executeJavaScript:async()=>{executions++;late=()=>ipc.emit('cliResult',{sender:{id:17}},JSON.stringify({sessionId:'s',invocationId:input.invocationId,
    reply:{ok:true,json:JSON.stringify(artifact('source'))}}));return {ok:true,accepted:true,invocationId:input.invocationId};}};
  await assert.rejects(()=>invokeOriginalReadonlyArtifact(ipc,contents,value=>{input=value;return 'factory';},'s',request,'source',20,context),/timed out|timeout/i);
  assert.equal(ipc.listenerCount('cliResult'),0);assert.equal(executions,1);late();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(ipc.listenerCount('cliResult'),0);assert.equal(executions,1);
});

for(const stage of ['source','enet','epro2'])test(stage+' transport rejects forged frame correlation and removes the listener without replay',async()=>{
  const f=transport(stage,frame=>{frame.reply.json=JSON.stringify({...artifact(stage),after:{...context,tab_id:'wrong'}});});
  await assert.rejects(f.run());assert.equal(f.executions,1);assert.equal(f.ipc.listenerCount('cliResult'),0);
});

test('CLI accepts only the four reviewed flags and explicit request bytes digest',()=>{
  const args=['--runtime-root','D:\\runtime','--run-root','D:\\fresh-run','--request','D:\\request.json','--request-sha256','f'.repeat(64)];
  assert.deepEqual(parseOriginalReadonlyCliArgs(args),{runtimeRoot:'D:\\runtime',runRoot:'D:\\fresh-run',request:'D:\\request.json',requestSha256:'f'.repeat(64)});
  for(const bad of [args.slice(0,-2),[...args,'--code','return true'],[...args,'--mode','module-assembly'],[...args,'--request','D:\\other.json'],
    args.map(v=>v==='f'.repeat(64)?'F'.repeat(64):v),args.map(v=>v==='D:\\fresh-run'?'--code':v)])
    assert.throws(()=>parseOriginalReadonlyCliArgs(bad));
});

test('child environment drops inherited write modes and injection settings without changing the parent environment',()=>{
  const base={SystemRoot:'C:\\Windows',PATH:'D:\\tools',PATHEXT:'.EXE',SystemDrive:'C:',HOME:'C:\\old',USERPROFILE:'C:\\old',
    TEMP:'C:\\old',TMP:'C:\\old',TMPDIR:'C:\\old',APPDATA:'C:\\old',LOCALAPPDATA:'C:\\old',
    EDA_OWNED_PROBE_MODE:'module-assembly',EDA_OWNED_E5_SAVE_CLOSE:'1',eda_owned_project_import:'1',NODE_OPTIONS:'--require D:\\inject.cjs',
    node_path:'D:\\inject',ELECTRON_RUN_AS_NODE:'1',AWS_SECRET_ACCESS_KEY:'do-not-forward',UNRELATED_TOKEN:'do-not-forward'};
  const before=structuredClone(base),root='D:\\fresh-readonly';
  const env=sanitizeOriginalReadonlyChildEnv(requestFor(),root,base);assert.deepEqual(base,before);
  assert.equal(env.EDA_OWNED_PROBE_MODE,'original-source-readonly-v1');assert.equal(env.EDA_OWNED_PROBE_ROOT,root);
  assert.equal(env.EDA_OWNED_ORIGINAL_REQUEST,path.join(root,'request.json'));assert.equal(env.SystemRoot,base.SystemRoot);assert.equal(env.PATH,base.PATH);
  for(const key of ['EDA_OWNED_E5_SAVE_CLOSE','eda_owned_project_import','NODE_OPTIONS','node_path','ELECTRON_RUN_AS_NODE','AWS_SECRET_ACCESS_KEY','UNRELATED_TOKEN'])
    assert.equal(Object.hasOwn(env,key),false,key);
  for(const key of ['HOME','USERPROFILE','TEMP','TMP','TMPDIR','APPDATA','LOCALAPPDATA'])assert.ok(env[key].startsWith(root+path.sep),key);
});

function childFixture(){const child=new EventEmitter();child.pid=321;return child;}
test('child supervision observes one owned exit and removes its listeners even when launch evidence fails',async()=>{
  for(const launchThrows of [false,true]){
    const child=childFixture();let launches=0;const running=superviseOriginalReadonlyChild(child,()=>{launches++;if(launchThrows)throw Error('launch evidence denied');},100);
    child.emit('close',0,null);const result=await running;assert.equal(result.state,launchThrows?'unknown':'exited');assert.equal(result.pid,321);
    assert.deepEqual(result.exit,{code:0,signal:null});assert.equal(launches,1);assert.equal(child.listenerCount('close'),0);assert.equal(child.listenerCount('error'),0);
    if(launchThrows)assert.match(result.launch_record_error,/denied/);
  }
});

test('child timeout retains unknown and a late close cannot upgrade or replay ownership',async()=>{
  const child=childFixture();let launches=0;const result=await superviseOriginalReadonlyChild(child,()=>{launches++;},20);
  assert.equal(result.state,'unknown');assert.equal(result.exit,null);assert.equal(launches,1);assert.equal(child.listenerCount('close'),0);assert.equal(child.listenerCount('error'),0);
  child.emit('close',0,null);await new Promise(resolve=>setImmediate(resolve));assert.equal(result.state,'unknown');assert.equal(result.exit,null);assert.equal(launches,1);
});

test('child startup errors remain unknown even with a subsequent zero exit',async()=>{
  const child=childFixture(),running=superviseOriginalReadonlyChild(child,()=>{},100);child.emit('error',Error('spawn failed'));child.emit('close',0,null);
  const result=await running;assert.equal(result.state,'unknown');assert.match(result.error,/spawn failed/);assert.equal(child.listenerCount('close'),0);
});

function lifecycleFixture(){
  return {host:{pid:321,mode:'original-source-readonly-v1',status:'probe-operations-returned',design_write:'not-run',project_bytes_unchanged:true,
      host_observation:{active_before:true,reused:false,active_after_dispose:false}},
    editor:{window_destroyed:true,design_write:'not-run',original_source:{contract:'original-source-readonly-v1',artifacts:[{},{},{}]}},
    exit:{code:0,signal:null},census:[],pid:321};
}
test('only observed clean exit, disposal and empty OS census can produce a candidate; revision remains unknown',()=>{
  const f=lifecycleFixture(),result=evaluateOriginalReadonlyLifecycle(f.host,f.editor,f.exit,f.census,f.pid);
  assert.equal(result.state,'original-source-readback-candidate');assert.equal(result.engineering_verified,false);
  assert.equal(result.fresh_process_verified,false);assert.equal(result.revision_authority,'unknown');assert.equal(result.enet_page_scope,'unknown');
  for(const change of [f=>f.exit=null,f=>f.exit.code=95,f=>f.exit.signal='SIGTERM',f=>f.census=null,f=>f.census=[{pid:322}],
    f=>f.host.pid=322,f=>f.host.status='failed',f=>f.host.design_write='unknown',f=>f.host.project_bytes_unchanged=false,
    f=>f.host.host_observation.active_after_dispose=true,f=>f.host.host_observation.active_after_dispose=undefined,
    f=>f.host.host_observation.reused=true,f=>f.editor.window_destroyed=false,f=>f.editor.original_source.artifacts.pop()]){
    const bad=lifecycleFixture();change(bad);assert.throws(()=>evaluateOriginalReadonlyLifecycle(bad.host,bad.editor,bad.exit,bad.census,bad.pid),/unknown|incomplete/);
  }
});
