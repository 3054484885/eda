import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {createHash,webcrypto} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

// The parent intake suite builds once before this file in the serial test run.
// A standalone invocation must first build; missing exports fail instead of skipping.
const bundle=await readFile(new URL('../../../.runtime/eext-intake/host-bundle.js',import.meta.url),'utf8');
const hash=value=>createHash('sha256').update(value).digest('hex');
const packed=spawnSync('python',['-c','import json,zipfile,hashlib,sys;z=zipfile.ZipFile(sys.argv[1]);print(json.dumps({"manifest":json.loads(z.read("extension.json")),"bundle_sha256":hashlib.sha256(z.read("dist/index.js")).hexdigest()}))',
  fileURLToPath(new URL('../../../.runtime/eext-intake/eda-source-intake.eext',import.meta.url))],{encoding:'utf8',windowsHide:true,env:process.env});
assert.equal(packed.status,0,packed.stderr);const packedMetadata=JSON.parse(packed.stdout),packedManifest=packedMetadata.manifest;
assert.equal(packedMetadata.bundle_sha256,hash(bundle),'menu integration must use the bundle from the same actual package');
const projectRoot='D:\\readback-projects',slot=projectRoot+'\\.ai-intake-v2';
const runId='00000000-0000-4000-8000-000000000001',readbackId='00000000-0000-4000-8000-000000000002';
const projectId='a'.repeat(64),pageId='b'.repeat(32),tabId='source-tab';
const runRoot=slot+'\\jobs\\'+runId,outputRoot=slot+'\\readbacks\\'+readbackId;
const projectPath=runRoot+'\\import-output\\Source\\Source.eprj3';
const requestPath=slot+'\\readback-request.json',intakePath=runRoot+'\\receipts\\intake-'+runId+'.json';
const manifest=Buffer.from('{"name":"original source","format":"folder"}\n');
const pageSource='{"type":"DOCHEAD","ticket":1}||{"docType":"SCH_PAGE","uuid":"'+pageId+'"}|\n';
const enet=JSON.stringify({projectId,version:'test',components:{c1:{props:{},pins:{}}}})+'\n';
const archive=Uint8Array.from({length:96},(_,i)=>i===0?80:i===1?75:i);
const request={schema_version:1,kind:'eda-source-readback-request',operation:'capture',run_id:runId,readback_id:readbackId,
  project_path:projectPath,project_uuid:projectId,page_uuid:pageId,manifest_sha256:hash(manifest)};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function until(condition){for(let i=0;i<150;i++){if(condition())return;await tick();}assert.fail('readback operation did not settle');}

function harness(options={}){
  const files=new Map(),dirs=new Set([slot,outputRoot]);
  const req={...request,...options.request};
  const intake={schema_version:1,kind:'eda-source-intake-receipt',state:'api-returned-files-observed-candidate',run_id:runId,
    engineering_verified:false,api_result:{uuid:projectId},output_inventory:[{name:'Source.eprj3',isDirectory:false,fullPath:projectPath}],...options.intake};
  files.set(requestPath,new File([options.requestText??JSON.stringify(req)],requestPath));
  files.set(intakePath,new File([options.intakeText??JSON.stringify(intake)],intakePath));
  files.set(projectPath,new File([options.manifest??manifest],projectPath));
  if(options.occupied)files.set(outputRoot+'\\'+options.occupied,new File(['old evidence'],options.occupied));
  const calls=[],saves=[],timers=new Map();let timerId=0,now=0,projectQueries=0,documentQueries=0,closed=false,release,closedTreeQueries=0;
  const record=async(name,args,value)=>{
    calls.push({name,args});
    if(options.hold===name)await new Promise(resolve=>{release=resolve;});
    if(options.throwAt===name)throw Error(name+' rejected');
    if(options.advanceAt===name)now=180001;
    return typeof value==='function'?value():value;
  };
  const listing=root=>[...files.keys()].filter(file=>file.startsWith(root+'\\')).map(file=>({name:file.split('\\').at(-1),isDirectory:false,fullPath:file}));
  const api={
    sys_Environment:{isClient:()=>options.client!==false,isOfflineMode:()=>options.offline!==false},
    sys_FileSystem:{
      getProjectsPaths:async()=>record('project-roots',[],[projectRoot]),
      readFileFromFileSystem:async file=>record('read',[file],files.get(file)),
      existsPathInFileSystem:async file=>record('exists',[file],dirs.has(file)||files.has(file)),
      listFilesOfFileSystem:async(root,recursive)=>record('list',[root,recursive],options.listing??listing(root)),
      saveFileToFileSystem:async(file,blob)=>{
        saves.push(file);await record('write',[file]);
        if(options.denyWrite===file)return false;
        files.set(file,new File([options.alterReadback===file?'changed':await blob.arrayBuffer()],file));return true;
      },
    },
    dmt_Project:{
      openProject:async(...args)=>record('open-project',args,true),
      waitForReady:async(...args)=>record('project-ready',args,options.projectReady??true),
      getCurrentProjectInfo:async()=>record('project-context',[],()=>({uuid:++projectQueries===options.wrongProjectAt?'c'.repeat(64):projectId})),
    },
    dmt_EditorControl:{
      openDocument:async(...args)=>record('open-document',args,options.tab??tabId),
      waitForDocumentReady:async(...args)=>record('document-ready',args,options.documentReady??true),
      closeDocument:async(...args)=>{const value=await record('close',args,options.close??true);if(value===true)closed=true;return value;},
      getSplitScreenTree:async()=>record('tree',[],()=>{
        if(closed&&options.treeAfterClose){const index=closedTreeQueries++;return options.treeAfterClose[Math.min(index,options.treeAfterClose.length-1)];}
        return options.tree??{id:'root',tabs:closed&&!options.keepClosedTab?[]:[{tabId}]};
      }),
    },
    dmt_SelectControl:{getCurrentDocumentInfo:async()=>record('document-context',[],()=>({uuid:pageId,parentProjectUuid:projectId,tabId,
      documentType:1,...(++documentQueries===options.wrongDocumentAt?options.documentPatch??{uuid:'c'.repeat(32)}:{})}))},
    sch_Document:{
      waitForAllDocsConsistent:async(...args)=>record('canvas',args,options.barrier??{ok:true,timeout:false}),
      save:async(...args)=>record('save',args,options.save??true),
    },
    sch_SourceDocument:{
      waitForPersistReady:async(...args)=>record('persist',args,options.persist??{ok:true,value:{pendingDocs:[],notApplicable:false}}),
      getPersistState:async(...args)=>record('persist-state',args,options.persistState??{ok:true,value:{isFolder:true,pendingDocs:[],pendingManifest:false}}),
    },
    sch_Netlist:{getNetlist:async(...args)=>record('enet',args,options.enet??enet)},
    sys_FileManager:{
      getDocumentSource:async(...args)=>record('source',args,options.source??pageSource),
      getProjectFileByProjectUuid:async(...args)=>record('export',args,options.archiveFile??new File([archive],projectPath+'\\export.epro2')),
    },
    sys_Dialog:{showInformationMessage:()=>{assert.fail('readback must not open an information dialog');}},
  };
  if(options.missing){const [owner,key]=options.missing;delete api[owner][key];}
  const context=vm.createContext({eda:api,File,Blob,TextEncoder,TextDecoder,Uint8Array,ArrayBuffer,
    crypto:{randomUUID:()=>webcrypto.randomUUID(),getRandomValues:value=>webcrypto.getRandomValues(value)},performance:{now:()=>now},
    setTimeout:(fn,ms)=>{const id=++timerId;timers.set(id,{fn,ms});return id;},clearTimeout:id=>timers.delete(id)});
  vm.runInContext(bundle,context,{filename:'source-readback-built-iife.js'});
  const ext=context.edaEsbuildExportName;
  assert.equal(typeof ext.parseSourceReadbackRequest,'function','build the current source readback extension before running this suite');
  assert.equal(typeof ext.readbackSource,'function','build the current source readback extension before running this suite');
  const settleTimers=()=>[...timers].filter(([,item])=>item.ms===200);
  return {files,api,calls,saves,timers,ext,run:()=>ext.readbackSource(),release:()=>release?.(),
    settlePending:()=>settleTimers().length===1,
    advanceSettle:async()=>{const pending=settleTimers();assert.equal(pending.length,1,'exactly one controlled 200 ms settle wait must be pending');
      const [id,item]=pending[0];timers.delete(id);now+=200;item.fn();await tick();},
    expire:()=>{const deadlines=[...timers].filter(([,item])=>item.ms!==200);assert.equal(deadlines.length,1,'expire only the operation deadline, never its settle wait');
      const [id,item]=deadlines[0];assert.ok(item.ms>200&&item.ms<=15000);timers.delete(id);item.fn();}};
}
const named=(h,name)=>h.calls.filter(call=>call.name===name);
const noHost=h=>assert.equal(h.calls.filter(call=>['open-project','save','source','enet','export','close'].includes(call.name)).length,0);
const state=result=>result.receipt?.state??result.state;
const treeAfterClose=h=>h.calls.slice(h.calls.findIndex(call=>call.name==='close')+1).filter(call=>call.name==='tree');
function oneSaveClose(h){
  assert.equal(named(h,'save').length,1);assert.equal(named(h,'close').length,1);
  assert.equal(named(h,'open-project').length,0);assert.equal(named(h,'open-document').length,0);
}
function schematicReadbackExport(manifest,exports){
  const items=manifest.headerMenus?.schematic?.flatMap(menu=>menu.menuItems??[])??[];
  const selected=items.filter(item=>item.registerFn==='readbackSource');
  assert.equal(selected.length,1,'the active schematic must expose exactly one source-readback entry');
  assert.equal(typeof exports[selected[0].registerFn],'function','the packaged schematic entry must resolve to its own bundled export');
  return ()=>exports[selected[0].registerFn]();
}

/** 0.3.1 persisted a flat traversal while retaining each directory's nested children. */
function legacyIntakeInventory(){
  const base=runRoot+'\\import-output\\Source';
  const row=(name,isDirectory,relativePath,subFiles)=>({name,isDirectory,
    fullPath:base+'\\'+(relativePath==='Source'?'':relativePath.slice('Source/'.length).replaceAll('/','\\')+'\\')+name,
    relativePath,...(subFiles?{subFiles}:{})});
  const intro=row('eprj3-intro.md',false,'Source'),project=row('Source.eprj3',false,'Source');
  const pcbFile=row('PCB.epcb2',false,'Source/pcb'),pcb=row('pcb',true,'Source',[pcbFile]);
  const source=row('Schematic.esch2',false,'Source/sch/Schematics'),config=row('Schematics.ecfg',false,'Source/sch/Schematics');
  const schematic=row('Schematics',true,'Source/sch',[source,config]),sch=row('sch',true,'Source',[schematic]);
  const top={name:'Source',isDirectory:true,fullPath:base,relativePath:'',subFiles:[intro,project,pcb,sch]};
  const flat=[];const walk=node=>{flat.push(JSON.parse(JSON.stringify(node)));for(const child of node.subFiles??[])walk(child);};walk(top);
  return flat;
}

test('source readback request is frozen and rejects ambiguous identity, path and operation contracts',()=>{
  const h=harness(),value=h.ext.parseSourceReadbackRequest(JSON.stringify(request),slot);
  assert.equal(Object.isFrozen(value),true);assert.equal(value.project_path,projectPath);
  for(const patch of [{schema_version:true},{kind:'other'},{operation:'import'},{readback_id:runId},{run_id:'bad'},
    {project_uuid:'A'.repeat(64)},{page_uuid:'x'.repeat(32)},{manifest_sha256:'bad'},{project_path:'D:\\outside.eprj3'},
    {project_path:runRoot+'\\import-output\\..\\outside.eprj3'},{extra:1}])
    assert.throws(()=>h.ext.parseSourceReadbackRequest(JSON.stringify({...request,...patch}),slot));
  for(const raw of ['\ufeff'+JSON.stringify(request),JSON.stringify(request)+'true',JSON.stringify(request).replace('"run_id":','"run_id":"'+runId+'","run_\\u0069d":')])
    assert.throws(()=>h.ext.parseSourceReadbackRequest(raw,slot));
});

for(const operation of ['capture','save-close'])test('the packaged schematic menu dispatches '+operation+' against the already-active source page',async()=>{
  const h=harness({request:{operation}}),beforeManifest=JSON.stringify(packedManifest);
  assert.equal(packedManifest.version,'0.4.2');assert.equal(packedManifest.headerMenus.sch,undefined);
  const invoke=schematicReadbackExport(packedManifest,h.ext),result=await invoke();
  assert.equal(state(result),'source-readback-candidate');assert.equal(result.receipt_saved,true);
  assert.equal(result.receipt.context.project_uuid,projectId);assert.equal(result.receipt.context.page_uuid,pageId);
  assert.equal(result.receipt.context.tab_id,tabId);assert.equal(named(h,'open-project').length,0);assert.equal(named(h,'open-document').length,0);
  assert.equal(named(h,'export').length,1);assert.equal(named(h,'close').length,operation==='save-close'?1:0);
  assert.equal(JSON.stringify(packedManifest),beforeManifest);
});

for(const [label,menus] of [['missing schematic',{}],['home-only route',{home:[{menuItems:[{registerFn:'readbackSource'}]}]}],
  ['deprecated alias only',{sch:[{menuItems:[{registerFn:'readbackSource'}]}]}]])
  test('an unavailable active-schematic menu cannot be counted as callable: '+label,()=>{
    const h=harness();assert.throws(()=>schematicReadbackExport({...packedManifest,headerMenus:menus},h.ext),/active schematic/);
    noHost(h);assert.equal(h.saves.length,0);
  });

for(const operation of ['capture','save-close'])test(operation+' pins imported source, captures exact raw artifacts, and retains candidate scope',async()=>{
  const h=harness({request:{operation}}),result=await h.run();
  assert.equal(state(result),'source-readback-candidate');assert.equal(result.receipt_saved,true);assert.equal(result.outcome_unknown,false);
  assert.equal(result.receipt.engineering_verified,false);assert.equal(result.receipt.fresh_process_verified,false);assert.equal(result.receipt.revision_authority,'unknown');
  assert.equal(named(h,'open-project').length,0);assert.equal(named(h,'project-ready').length,0);
  assert.equal(named(h,'open-document').length,0);assert.equal(named(h,'document-ready').length,0);assert.deepEqual(named(h,'enet')[0].args,['JLCEDA']);
  assert.deepEqual(named(h,'export')[0].args,[projectId,'source-readback',undefined,'epro2']);
  for(const [name,bytes] of [['source-page.esch2',Buffer.from(pageSource)],['source.enet',Buffer.from(enet)],['project.epro2',Buffer.from(archive)]]){
    const target=outputRoot+'\\'+name;assert.deepEqual(Buffer.from(await h.files.get(target).arrayBuffer()),bytes);
    const observed=result.receipt.artifacts.find(item=>item.path===target);assert.equal(observed.actual_bytes,bytes.length);assert.equal(observed.actual_sha256,hash(bytes));assert.equal(observed.readback_matched,true);
  }
  assert.ok(h.saves.indexOf(outputRoot+'\\readback.intent.json')<h.saves.indexOf(outputRoot+'\\source.enet'));
  if(operation==='capture'){assert.equal(named(h,'save').length,0);assert.equal(named(h,'close').length,0);assert.equal(named(h,'persist').length,0);}
  else {assert.equal(named(h,'save').length,1);assert.equal(named(h,'close').length,1);assert.equal(result.receipt.tab_after_close.state,'absent');
    assert.ok(h.calls.findIndex(c=>c.name==='persist-state')<h.calls.findIndex(c=>c.name==='source'));}
});

test('the exact legacy flat-plus-nested intake representation resolves one manifest without rewriting prior evidence',async()=>{
  const inventory=legacyIntakeInventory();assert.equal(inventory.length,9);
  const h=harness({intake:{output_inventory:inventory}}),before=await h.files.get(intakePath).text(),result=await h.run();
  assert.equal(state(result),'source-readback-candidate');assert.equal(result.receipt_saved,true);
  assert.equal(await h.files.get(intakePath).text(),before);assert.equal(named(h,'export').length,1);
});

for(const [label,mutate] of [
  ['nested directory type conflicts with its flat entry',rows=>{rows[0].subFiles[1].isDirectory=true;}],
  ['nested child name conflicts with its flat path',rows=>{rows[0].subFiles[1].name='Other.eprj3';}],
  ['nested metadata disagrees despite identical path and type',rows=>{rows[0].subFiles[1].relativePath='Source/other';}],
  ['a nested child is missing from the flat traversal',rows=>{rows.splice(rows.findIndex(row=>row.fullPath===projectPath),1);}],
  ['a real repeated flat manifest remains a duplicate',rows=>{rows.push(JSON.parse(JSON.stringify(rows.find(row=>row.fullPath===projectPath))));}],
])test('legacy inventory compatibility refuses '+label+' before intent or capture',async()=>{
  const inventory=legacyIntakeInventory();mutate(inventory);
  const h=harness({intake:{output_inventory:inventory}}),before=await h.files.get(intakePath).text(),result=await h.run();
  assert.equal(state(result),'blocked');noHost(h);assert.equal(h.saves.length,0);assert.equal(await h.files.get(intakePath).text(),before);
});

for(const occupied of ['readback.intent.json','readback-receipt.json','old.bin'])test('occupied readback output refuses '+occupied+' without opening a host or overwriting',async()=>{
  const h=harness({occupied}),before=await h.files.get(outputRoot+'\\'+occupied).text(),result=await h.run();
  assert.equal(state(result),'blocked');noHost(h);assert.equal(h.saves.length,0);assert.equal(await h.files.get(outputRoot+'\\'+occupied).text(),before);
});

for(const options of [{request:{project_path:'D:\\other\\Source.eprj3'}},{request:{manifest_sha256:'f'.repeat(64)}},
  {intake:{state:'unknown'}},{intake:{api_result:{uuid:'c'.repeat(64)}}},{intake:{output_inventory:[]}},
  {intakeText:'{"schema_version":1,"schema_\\u0076ersion":1}'},{missing:['sys_FileManager','getDocumentSource']}])
  test('unbound source evidence is rejected before intent and host access '+JSON.stringify(options),async()=>{
    const h=harness(options),result=await h.run();assert.equal(state(result),'blocked');noHost(h);assert.equal(h.saves.length,0);
  });

for(const options of [{wrongProjectAt:1},{wrongDocumentAt:1},{wrongDocumentAt:1,documentPatch:{tabId:''}},
  {wrongDocumentAt:1,documentPatch:{parentProjectUuid:'c'.repeat(64)}},{wrongDocumentAt:1,documentPatch:{documentType:2}}])
  test('the page must already be active with an exact source identity before intent '+JSON.stringify(options),async()=>{
    const h=harness(options),result=await h.run();assert.equal(state(result),'blocked');noHost(h);assert.equal(h.saves.length,0);
  });

for(const options of [{wrongProjectAt:2},{wrongDocumentAt:2},{wrongDocumentAt:2,documentPatch:{tabId:'other-tab'}},
  {wrongDocumentAt:2,documentPatch:{parentProjectUuid:'c'.repeat(64)}},{wrongDocumentAt:2,documentPatch:{documentType:2}},
  {barrier:{ok:false,timeout:false}},{barrier:{ok:true,timeout:true}}])
  test('host context and readiness changes remain unknown without export '+JSON.stringify(options),async()=>{
    const h=harness(options),result=await h.run();assert.equal(state(result),'unknown');assert.equal(result.outcome_unknown,true);assert.equal(named(h,'export').length,0);assert.equal(named(h,'close').length,0);
  });

for(const options of [{save:false},{persist:{ok:false,value:{pendingDocs:[]}}},{persist:{ok:true,value:{pendingDocs:['pending']}}},
  {persist:{ok:true,value:{pendingDocs:[],notApplicable:true}}},{persistState:{ok:true,value:{isFolder:false,pendingDocs:[],pendingManifest:false}}},
  {persistState:{ok:true,value:{isFolder:true,pendingDocs:[],pendingManifest:true}}},{persistState:{ok:true,value:{isFolder:true,pendingDocs:['pending'],pendingManifest:false}}}])
  test('save-close refuses unsuccessful or undrained persistence '+JSON.stringify(options),async()=>{
    const h=harness({...options,request:{operation:'save-close'}}),result=await h.run();assert.equal(state(result),'unknown');assert.equal(named(h,'source').length,0);assert.equal(named(h,'close').length,0);
  });

for(const invalid of [JSON.stringify({projectId:'c'.repeat(64),components:{}}),'{"projectId":"'+projectId+'","components":{},"compone\\u006ets":{}}',
  JSON.stringify({projectId,components:[]}),JSON.stringify({projectId,components:{},extra:true}),'\ufeff'+enet])
  test('invalid ENET is retained as a failed capture without archive export '+invalid.slice(0,65),async()=>{
    const h=harness({enet:invalid}),result=await h.run();assert.equal(state(result),'unknown');assert.equal(named(h,'export').length,0);assert.equal(h.files.has(outputRoot+'\\source.enet'),false);
  });

test('archive File.name is metadata; full paths do not prevent exact byte capture',async()=>{
  const h=harness({archiveFile:new File([archive],'D:\\exports\\full-path-name.epro2')}),result=await h.run();
  assert.equal(state(result),'source-readback-candidate');assert.equal(result.receipt.export_file_metadata.api_file_name,'D:\\exports\\full-path-name.epro2');
  assert.deepEqual(Buffer.from(await h.files.get(outputRoot+'\\project.epro2').arrayBuffer()),Buffer.from(archive));
});

for(const options of [{source:'x'.repeat(8*1024*1024+1)},{enet:'x'.repeat(4*1024*1024+1)},
  {archiveFile:new File([new Uint8Array(4*1024*1024+1)],'full-path.epro2')}])
  test('raw evidence budgets fail without oversized artifact writes '+Object.keys(options)[0],async()=>{
    const h=harness(options),result=await h.run();assert.equal(state(result),'unknown');assert.equal(h.files.has(outputRoot+'\\project.epro2'),false);
  });

for(const options of [{close:false},{tree:{id:'root'}},{tree:{id:'root',tabs:[],children:[]}}])
  test('save-close requires true close and complete target-tab absence '+JSON.stringify(options),async()=>{
    const h=harness({...options,request:{operation:'save-close'}}),result=await h.run();assert.equal(state(result),'unknown');assert.equal(result.receipt.tab_after_close,undefined);
  });

test('one successful close may settle from a present tab to absent through read-only polling',async()=>{
  const h=harness({request:{operation:'save-close'},treeAfterClose:[{id:'root',tabs:[{tabId}]},{id:'root',tabs:[]}]}),running=h.run();
  await until(()=>h.settlePending());assert.equal(treeAfterClose(h).length,1);oneSaveClose(h);
  assert.equal(h.files.has(outputRoot+'\\readback-receipt.json'),false);
  await h.advanceSettle();const result=await running;
  assert.equal(state(result),'source-readback-candidate');assert.equal(result.receipt_saved,true);assert.equal(result.outcome_unknown,false);
  assert.equal(result.receipt.tab_after_close.state,'absent');assert.equal(result.receipt.tab_after_close.poll_count,2);
  assert.equal(result.receipt.tab_after_close.settled_after_ms,200);assert.equal(treeAfterClose(h).length,2);oneSaveClose(h);
  assert.equal(h.timers.size,0);
});

test('a tab that stays present reaches the bounded settle limit without another save, close or open',async()=>{
  const h=harness({request:{operation:'save-close'},keepClosedTab:true});let completed=false;
  const running=h.run().then(result=>{completed=true;return result;});await until(()=>h.settlePending());
  let waits=0;
  while(!completed&&waits<25){await h.advanceSettle();waits++;await until(()=>completed||h.settlePending());}
  assert.equal(completed,true,'settle must terminate after at most 25 controlled waits');const result=await running;
  assert.equal(state(result),'unknown');assert.equal(result.outcome_unknown,true);assert.ok(waits<=25);
  const observation=result.receipt.tab_after_close;
  assert.equal(observation.state,'present');assert.equal(observation.tab_id,tabId);
  assert.equal(observation.poll_count,treeAfterClose(h).length);assert.ok(observation.poll_count>1&&observation.poll_count<=26);
  assert.ok(observation.settled_after_ms>=0&&observation.settled_after_ms<5000);assert.equal(observation.evidence_trust,'host-sample-candidate');
  assert.equal(result.receipt.engineering_verified,false);assert.notEqual(state(result),'source-readback-candidate');oneSaveClose(h);
  const persisted=JSON.parse(await h.files.get(outputRoot+'\\readback-receipt.json').text());
  assert.equal(persisted.state,'unknown');assert.equal(persisted.tab_after_close.state,'present');
  assert.equal(persisted.tab_after_close.poll_count,observation.poll_count);
  const calls=h.calls.length,saved=[...h.saves];assert.equal(state(await h.run()),'blocked');assert.equal(h.calls.length,calls);assert.deepEqual(h.saves,saved);
  assert.equal(h.timers.size,0);
});

test('malformed post-close tree coverage stops immediately instead of being polled into success',async()=>{
  const h=harness({request:{operation:'save-close'},treeAfterClose:[{id:'root'},{id:'root',tabs:[]}]}),result=await h.run();
  assert.equal(state(result),'unknown');assert.equal(result.outcome_unknown,true);assert.equal(treeAfterClose(h).length,1);
  assert.equal(h.settlePending(),false);assert.equal(result.receipt.tab_after_close,undefined);oneSaveClose(h);
});

test('deactivate during a settle wait prevents its late completion from dispatching another tree read or write',async()=>{
  const h=harness({request:{operation:'save-close'},treeAfterClose:[{id:'root',tabs:[{tabId}]},{id:'root',tabs:[]}]}),running=h.run();
  await until(()=>h.settlePending());const beforeCalls=h.calls.length,beforeSaves=[...h.saves];oneSaveClose(h);
  h.ext.deactivate();await h.advanceSettle();const result=await running;
  assert.equal(state(result),'unknown');assert.equal(result.outcome_unknown,true);assert.equal(result.receipt_saved,false);
  await tick();assert.equal(h.calls.length,beforeCalls);assert.deepEqual(h.saves,beforeSaves);assert.equal(treeAfterClose(h).length,1);oneSaveClose(h);
  assert.equal(state(await h.run()),'blocked');assert.equal(h.calls.length,beforeCalls);assert.deepEqual(h.saves,beforeSaves);
  assert.equal(h.files.has(outputRoot+'\\readback-receipt.json'),false);assert.equal(h.timers.size,0);
});

test('an expired settle operation cannot resume polling or writing when its 200 ms callback returns late',async()=>{
  const h=harness({request:{operation:'save-close'},treeAfterClose:[{id:'root',tabs:[{tabId}]},{id:'root',tabs:[]}]}),running=h.run();
  await until(()=>h.settlePending());const beforeCalls=h.calls.length,beforeSaves=[...h.saves];
  h.expire();const result=await running;assert.equal(state(result),'unknown');assert.equal(result.outcome_unknown,true);assert.equal(result.receipt_saved,false);
  assert.equal(h.calls.length,beforeCalls);assert.deepEqual(h.saves,beforeSaves);await h.advanceSettle();await tick();
  assert.equal(h.calls.length,beforeCalls);assert.deepEqual(h.saves,beforeSaves);assert.equal(treeAfterClose(h).length,1);oneSaveClose(h);
  assert.equal(state(await h.run()),'blocked');assert.equal(h.calls.length,beforeCalls);assert.deepEqual(h.saves,beforeSaves);assert.equal(h.timers.size,0);
});

test('a timed-out export stops the run; its late return cannot create artifacts or a success receipt',async()=>{
  const h=harness({hold:'export'}),running=h.run();await until(()=>named(h,'export').length===1);const before=[...h.saves];
  h.expire();const result=await running;assert.equal(state(result),'unknown');assert.equal(result.outcome_unknown,true);assert.equal(result.receipt_saved,false);
  h.release();await tick();await tick();assert.deepEqual(h.saves,before);assert.equal(h.files.has(outputRoot+'\\project.epro2'),false);
});

for(const [operation,pending] of [['capture','source'],['capture','export'],['save-close','source'],['save-close','export'],['save-close','persist'],['save-close','persist-state']])
  test('deactivate blocks late '+operation+' '+pending+' completion from writing artifacts, closing or replaying',async()=>{
    const h=harness({request:{operation},hold:pending}),running=h.run();await until(()=>named(h,pending).length===1);
    const savedBefore=[...h.saves],callsBefore=h.calls.length;h.ext.deactivate();h.release();
    const result=await running;assert.equal(state(result),'unknown');assert.equal(result.outcome_unknown,true);
    assert.equal(result.receipt_saved,false);await tick();await tick();assert.deepEqual(h.saves,savedBefore);
    assert.equal(named(h,'close').length,0);assert.equal(h.files.has(outputRoot+'\\source-page.esch2'),false);
    assert.equal(h.files.has(outputRoot+'\\source.enet'),false);assert.equal(h.files.has(outputRoot+'\\project.epro2'),false);
    assert.equal(h.files.has(outputRoot+'\\readback-receipt.json'),false);
    const callsAfter=h.calls.length,savedAfter=[...h.saves],again=await h.run();
    assert.equal(state(again),'blocked');assert.equal(h.calls.length,callsAfter);assert.deepEqual(h.saves,savedAfter);
    assert.ok(callsAfter>=callsBefore);
  });

test('deactivate while project-root discovery is pending prevents any filesystem or host dispatch after its late return',async()=>{
  const h=harness({hold:'project-roots'}),running=h.run();await until(()=>named(h,'project-roots').length===1);
  h.ext.deactivate();h.release();const result=await running;
  assert.notEqual(state(result),'source-readback-candidate');assert.equal(h.saves.length,0);assert.equal(named(h,'read').length,0);noHost(h);
  const count=h.calls.length;await h.run();assert.equal(h.calls.length,count);
});

test('write readback mismatch keeps intent and stops instead of calling the host or replaying',async()=>{
  const target=outputRoot+'\\readback.intent.json',h=harness({alterReadback:target}),result=await h.run();
  assert.equal(state(result),'unknown');assert.equal(result.receipt_saved,false);noHost(h);assert.deepEqual(h.saves,[target]);
});
